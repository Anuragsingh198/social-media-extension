"""Patch project preferences without rewriting task maps or completed media receipts."""
import copy
import json
import math

from .cloud.contracts import canonical, sha
from .storage import ServiceError
from .storage_browser import redact
from .repository import stamp

VOICE={'voiceId','voiceLabel','voiceSettings'}
VISUAL={'ratio','visualMode','visualSeconds','clipSeconds','reuseCharacters'}
OUTPUT={'burnSubtitles','musicVolume'}
FIELDS=VOICE|VISUAL|OUTPUT|{'retryChecks','writerPlatform'}


def version(state):return sha(canonical(state.get('settings',{})))


def locks(state):
    result={}
    if state.get('operations',{}).get('story') in ('inflight','done'):result['writerPlatform']='The writer is fixed after story generation starts.'
    if state.get('audio'):
        result.update({key:'Voice is fixed after narration starts to preserve audio consistency.' for key in VOICE})
    if state.get('video') or state.get('visualPlans'):
        result.update({key:'Visual timing and style are fixed after visual planning starts.' for key in VISUAL})
    if (state.get('render') or {}).get('status') in ('inflight','complete'):
        result.update({key:'Output settings are fixed for an existing render. Use a new assembly attempt to change them.' for key in OUTPUT})
    return result


def inspect(state):return {'settings':redact(state.get('settings',{})),'expected':version(state),'locks':locks(state),'videoLength':state.get('videoLength')}


def patch(service,project,data):
    state=json.loads(service.repository.checkpoint(project))
    if data.get('expected')!=version(state):raise ServiceError('Settings changed. Reload the editor before saving.',409)
    changes=data.get('changes')
    if not isinstance(changes,dict) or not set(changes)<=FIELDS:raise ServiceError('Only supported project preferences can be edited here.')
    frozen=locks(state)
    settings=copy.deepcopy(state.get('settings',{}))
    for name,value in changes.items():
        if value==settings.get(name):continue
        if name in frozen:raise ServiceError(frozen[name],409)
        if name=='writerPlatform':
            if value not in ('claude','chatgpt'):raise ServiceError('Choose Claude or ChatGPT for supported browser writing.')
        elif name in ('voiceId','voiceLabel'):
            if not isinstance(value,str) or len(value)>300:raise ServiceError('Use a voice label or ID up to 300 characters.')
        elif name=='voiceSettings':
            if not isinstance(value,dict) or len(canonical(value))>8192 or redact(value)!=value:raise ServiceError('Use a voice settings object without credentials, up to 8 KiB.')
        elif name in ('burnSubtitles','reuseCharacters'):
            if type(value) is not bool:raise ServiceError('Use explicit on/off preferences.')
        elif name in ('ratio','visualMode'):
            if value not in (('16:9','9:16','1:1') if name=='ratio' else ('image','video','mixed')):raise ServiceError('Choose a supported format.')
        else:
            ranges={'clipSeconds':(1,10),'visualSeconds':(2,10),'retryChecks':(0,5),'musicVolume':(0,.3)}
            low,high=ranges[name]
            if type(value) not in (int,float) or not math.isfinite(value) or not low<=value<=high or name=='retryChecks' and type(value) is not int:raise ServiceError('Invalid value for '+name+'.')
        settings[name]=value
    state['settings']=settings;state['updated']=stamp()
    # Completed tasks, progress, render receipts, prompts and unknown metadata are unchanged.
    service.write(project,data['lease'],'projects/'+project+'/project-state.json',json.dumps(state,ensure_ascii=False,indent=2).encode())
    return inspect(state)
