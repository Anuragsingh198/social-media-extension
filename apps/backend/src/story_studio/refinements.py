"""Persistent format-only prompt repair. Safety decisions are never auto-rewritten."""
import json
import re
import secrets

from .cloud.contracts import canonical, sha
from .repository import stamp
from .storage import ServiceError

MASTER='scene-prompt-refinement.md'
JOURNAL='assets/scene-refinements.json'
GUARD='Repair FORMAT/SYNTAX only. Never change scene meaning or rewrite a content-policy/safety rejection. Return a null prompt when review is required.\n\n'


def classify(reason, code=''):
    text=str(reason or '')
    if code=='FLOW_CONTENT_BLOCKED' or re.search(r'content policy|safety|unsafe|minor|blocked|sexual|violence|hate',text,re.I):return 'policy'
    if re.search(r'insufficient credits|not enough credits|out of credits|credit balance',text,re.I):return 'credits'
    if re.search(r'network|failed to fetch|service unavailable|connection|HTTP [45]\d\d',text,re.I):return 'network'
    if re.search(r'prompt (?:is )?too long|unsupported (?:prompt format|syntax|parameters?|characters?)|invalid prompt (?:format|syntax|parameters?)|prompt exceeds',text,re.I):return 'format'
    if re.search(r'prompt.{0,40}reject|invalid prompt|unsupported prompt|prompt.{0,40}not supported',text,re.I):return 'rejection'
    if re.search(r'temporar|try again later|generation failed|unable to generate',text,re.I):return 'temporary'
    return 'unknown'


class Refinements:
    def __init__(self,service):self.s=service
    def load(self,project):
        path=self.s.files.safe_file('projects/'+project+'/'+JOURNAL)
        return json.loads(path.read_bytes()) if path.exists() else {'version':1,'tasks':{}}
    def save(self,project,value):
        raw=canonical(value)
        if len(raw)>4*1024*1024:raise ServiceError('Scene repair history is full. Existing history is retained.')
        self.s.files.write('projects/'+project+'/'+JOURNAL,raw)
        self.s.repository.register_file(project,'projects/'+project+'/'+JOURNAL,raw)
    def state(self,project):return json.loads(self.s.repository.checkpoint(project))
    def checkpoint(self,project,state):
        state['updated']=stamp()
        self.s.repository.save_checkpoint(project,json.dumps(state,ensure_ascii=False,indent=2).encode())
    def config(self,state):
        defaults={'autoEnabled':False,'maxAttempts':2,'continueIndependent':True}
        saved=state.get('settings',{}).get('promptRefinement') or {}
        if not isinstance(saved,dict):return defaults
        for key,value in saved.items():
            if key=='maxAttempts' and type(value) is int and 0<=value<=5:defaults[key]=value
            elif key in ('autoEnabled','continueIndependent') and type(value) is bool:defaults[key]=value
        return defaults
    def record(self,project,item):
        state=self.state(project);entry=state.get('video',{}).get(item)
        if not entry:raise ServiceError('Scene task not found.',404)
        data=self.load(project)
        task=data['tasks'].setdefault(item,{'originalPrompt':entry.get('originalPrompt') or entry.get('prompt',''),'events':[],'versions':[],'operations':[]})
        reason=entry.get('error','');category=classify(reason,entry.get('errorCode',''))
        event={'at':stamp(),'attempt':state.get('attempts',{}).get(item,1),'category':category,'reason':reason,'code':entry.get('errorCode'),'prompt':entry.get('promptOverride') or entry.get('prompt') or task['originalPrompt'],'status':entry.get('status'),'file':entry.get('file'),'successfulVersion':entry.get('promptVersion')}
        identity=sha(canonical({k:v for k,v in event.items() if k!='at'}))
        if not task['events'] or task['events'][-1]['id']!=identity:task['events'].append({**event,'id':identity})
        task['category']=category
        if entry.get('status')=='done':
            task['successfulVersion']=entry.get('promptVersion') or 'original'
            task['assetReference']={'project':project,'path':entry.get('file')}  # Resolves through the verified R2 manifest.
        if category=='policy':task['safetyBlocked']=True
        self.save(project,data)
        return task
    def eligible(self,project,item):
        state=self.state(project);entry=state.get('video',{}).get(item)
        if not entry:raise ServiceError('Scene task not found.',404)
        if entry.get('kind')!='video':raise ServiceError('Claude format repair is available for video tasks only.',409)
        task=self.record(project,item)
        if task.get('safetyBlocked') or entry.get('status')=='blocked':raise ServiceError('Safety-blocked scenes require provider review; automatic rewriting and retries are unavailable.',409)
        if classify(entry.get('error'),entry.get('errorCode'))!='format':raise ServiceError('Only an explicitly diagnosed format/unsupported-syntax error can be repaired. Other failures require their own recovery.',409)
        return state,entry,task
    def context(self,project,item,entry):
        captured=self.s.context.capture(project,persist=False)
        clip=None
        for name,value in captured['documents'].items():
            if name.startswith('assets/clip-plan_'):
                clips=value.get('clips',[]) if isinstance(value,dict) else value if isinstance(value,list) else []
                clip=next((v for v in clips if v.get('id')==item),None)
                if clip:break
        if not clip:raise ServiceError('Saved scene context is missing. Review the scene before repair.',409)
        plan=captured['documents'].get('scenePlan',{})
        scenes=[v for chunk in plan.get('chunks',[]) for v in chunk.get('scenes',[])]
        index=next((i for i,v in enumerate(scenes) if v.get('id')==clip.get('scene_id')),None)
        story_path=self.s.files.safe_file('projects/'+project+'/story.md')
        story=story_path.read_text(encoding='utf-8')
        from .storage_browser import redact
        return redact({'story':story,'scene':scenes[index] if index is not None else clip,'rejectedPrompt':entry.get('promptOverride') or entry.get('prompt'),
            'reason':entry.get('error'),'narration':clip.get('narration'),'characters':plan.get('characters',[]),
            'previousScene':scenes[index-1] if index is not None and index else None,
            'nextScene':scenes[index+1] if index is not None and index+1<len(scenes) else None,
            'duration':clip.get('duration'),'style':plan.get('style'),'preferences':captured['state'].get('settings',{})})
    def prepare(self,project,item):
        state,entry,task=self.eligible(project,item);data=self.load(project);task=data['tasks'][item]
        if task['operations'] and task['operations'][-1]['status']=='inflight':
            operation=task['operations'][-1]
            path=self.s.files.safe_file('projects/'+project+'/assets/refinement_'+operation['id']+'-response.txt')
            if path.exists():
                raw=path.read_text(encoding='utf-8').strip()
                raw=re.sub(r'^```(?:json)?\s*|\s*```$','',raw)
                try:return {'ready':self.finish(project,item,operation['id'],json.loads(raw))}
                except ValueError:raise ServiceError('The saved Claude repair response needs manual review.',409)
            raise ServiceError('This Claude repair may already have been submitted. Its operation ID is retained; review it before requesting another call.',409)
        if task.get('ready'):return {'ready':task['ready']}
        if task.get('manualReview'):raise ServiceError('Claude requested manual review. Edit a format-only draft before continuing.',409)
        config=self.config(state)
        if not config['autoEnabled'] and not entry.get('repairRequested'):raise ServiceError('Enable format repair or queue this scene manually.',409)
        if len(task['operations'])>=config['maxAttempts']:raise ServiceError('Scene repair limit reached. Manual review is required.',409)
        registry=self.s.context.import_prompts(project)
        version=self.s.context.active_version(registry,MASTER)
        if '{{context}}' not in version['content']:raise ServiceError('The repair master must retain its {{context}} placeholder.',409)
        context=self.context(project,item,entry)
        operation={'id':secrets.token_hex(16),'status':'inflight','created':stamp(),'masterVersion':version['id'],'attempt':len(task['operations'])+1}
        prompt=GUARD+version['content'].replace('{{context}}',json.dumps(context,ensure_ascii=False))
        operation['requestSha256']=sha(prompt.encode())
        task['operations'].append(operation)
        data['tasks'][item]=task
        registry['bindings']['refine_'+operation['id']]={'task':item,'attempt':operation['attempt'],'recorded':stamp(),'prompts':{MASTER:version['id']},'evidence':'backend-reserved-before-Claude'}
        self.s.context.save_registry(project,registry)
        self.s.files.write('projects/'+project+'/assets/refinement-request_'+operation['id']+'.txt',prompt.encode())
        self.save(project,data)
        return {'operation':operation['id'],'prompt':prompt}
    def finish(self,project,item,operation_id,response):
        self.eligible(project,item)
        data=self.load(project);task=data['tasks'][item]
        operation=next((v for v in task['operations'] if v['id']==operation_id),None)
        if not operation:raise ServiceError('Unknown scene repair operation.',404)
        if operation['status']=='complete':return operation['result']
        if not isinstance(response,dict) or response.get('prompt') is not None and (not isinstance(response['prompt'],str) or not response['prompt'].strip() or len(response['prompt'])>16000):raise ServiceError('Claude repair output needs review.')
        prompt=response.get('prompt');identity=sha((prompt or '').encode())
        result={'id':identity,'prompt':prompt,'explanation':str(response.get('explanation',''))[:4000],'created':stamp(),'source':'Claude','masterVersion':operation['masterVersion']}
        operation.update(status='complete',result=result)
        if prompt:task['versions'].append(result);task['ready']=result
        else:task['manualReview']=True
        self.save(project,data)
        return result
    def apply(self,project,item,version):
        state,entry,_=self.eligible(project,item);data=self.load(project);task=data['tasks'][item]
        draft=next((v for v in task['versions'] if v['id']==version),None)
        if not draft:raise ServiceError('Scene prompt version not found.',404)
        if task.get('appliedVersion')==version and entry.get('status')=='pending':return {'entry':entry,'attempt':state.get('attempts',{}).get(item,1)}
        state.setdefault('attempts',{})[item]=state.get('attempts',{}).get(item,1)+1
        entry.update(status='pending',promptOverride=draft['prompt'],promptVersion=version,repairRequested=False)
        state['render']=None
        task['appliedVersion']=version;task.pop('ready',None)
        self.save(project,data);self.checkpoint(project,state)
        return {'entry':entry,'attempt':state['attempts'][item]}
    def edit(self,project,item,prompt):
        self.eligible(project,item)
        if not isinstance(prompt,str) or not prompt.strip() or len(prompt)>16000:raise ServiceError('Use a scene prompt up to 16000 characters.')
        data=self.load(project);task=data['tasks'][item]
        draft={'id':sha(prompt.encode()),'prompt':prompt,'explanation':'Manually edited format repair','created':stamp(),'source':'user'}
        task['versions'].append(draft);task['ready']=draft;task.pop('manualReview',None);self.save(project,data);return draft

    def regenerate(self,project,item,expected):
        state=self.state(project);entry=state.get('video',{}).get(item)
        if not entry:raise ServiceError('Scene task not found.',404)
        task=self.record(project,item)
        if task.get('safetyBlocked'):raise ServiceError('Safety-blocked scenes require provider review.',409)
        if entry.get('status')!='done' or not expected or entry.get('file')!=expected:
            raise ServiceError('Reload the completed scene before regenerating. Uncertain tasks require recovery.',409)
        state.setdefault('attempts',{})[item]=state.get('attempts',{}).get(item,1)+1
        # The previous file and journal receipt remain intact; use a new attempt filename.
        entry.update(status='pending')
        entry.pop('file',None)
        state['render']=None;state['status']='paused'
        self.checkpoint(project,state)
        return {'queued':True,'message':'Scene queued for a new attempt. Previous files are retained; run/resume to continue.'}
