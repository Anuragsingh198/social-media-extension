"""Registered browser instances. Session keys and live heartbeats never enter shared storage."""
import hashlib
import hmac
import json
import time

from .repository import compact,stamp
from .storage import ServiceError,valid_id

PLATFORMS={'claude','chatgpt','flow','elevenlabs','gemini'}
SUPPORTED=PLATFORMS-{'gemini'}
ROUTING='assets/profile-routing.json'
HISTORY='assets/profile-history.json'
HOLDS={'FLOW_CREDITS','RATE_LIMIT','AUTH_REQUIRED','ACCOUNT_RESTRICTED'}


class Profiles:
    def __init__(self,service):self.s=service;self.live={}
    def row(self,identity):
        row=self.s.repository.connection.execute('SELECT * FROM browser_profiles WHERE id=?',(identity,)).fetchone()
        return row
    def config(self,identity):
        row=self.row(identity)
        return json.loads(row['details']) if row else None
    def path(self,project,name):return self.s.files.safe_file('projects/'+project+'/'+name)
    def routing(self,project):
        path=self.path(project,ROUTING)
        return json.loads(path.read_bytes()) if path.exists() else {'enabled':False,'preferred':{},'holds':{}}
    def write(self,project,name,value):
        raw=compact(value).encode();self.s.files.write('projects/'+project+'/'+name,raw)
        self.s.repository.register_file(project,'projects/'+project+'/'+name,raw)
    def history(self,project):
        path=self.path(project,HISTORY)
        return json.loads(path.read_bytes()) if path.exists() else []
    def event(self,project,**value):
        history=self.history(project);history.append({'at':stamp(),**value})
        
        if len(compact(history).encode())>4*1024*1024:raise ServiceError('Profile history limit reached; existing history is retained.')
        self.write(project,HISTORY,history)
    def heartbeat(self,data):
        identity,proof=data.get('id'),data.get('proof')
        if not valid_id(identity) or not isinstance(proof,str) or len(proof)<32 or len(proof)>128:raise ServiceError('Invalid profile registration.')
        digest=hashlib.sha256(proof.encode()).hexdigest();row=self.row(identity)
        if row and not hmac.compare_digest(row['proof'],digest):raise ServiceError('This profile identity belongs to another installation.',403)
        config=self.config(identity) or {'id':identity,'name':'Chrome '+identity[-6:],'enabled':True,'priority':50,'platforms':[]}
        if not row:self.s.repository.connection.execute('INSERT INTO browser_profiles VALUES (?,?,?,?)',(identity,digest,compact(config),stamp()))
        available=data.get('available',{})
        if not isinstance(available,dict):raise ServiceError('Invalid platform inventory.')
        tabs={p:min(100,max(0,int(n))) for p,n in available.items() if p in PLATFORMS and type(n) is int}
        sessions={}
        projects=data.get('projects') or []
        if not isinstance(projects,list):raise ServiceError('Invalid project authorization list.')
        for entry in projects[:100]:
            try:self.s.access.authorize(entry['id'],entry['session']);sessions[entry['id']]=entry['session']
            except (ServiceError,KeyError,TypeError):continue
        self.live[identity]={'at':time.time(),'available':tabs,'sessions':sessions}
        return {'id':identity,'name':config['name'],'registered':True}
    def public(self,project):
        rows=self.s.repository.connection.execute('SELECT id,details FROM browser_profiles ORDER BY updated_at DESC').fetchall()
        claimed=self.s.repository.connection.execute("SELECT r.executor,r.project_id FROM workflow_runs r JOIN workflow_commands c ON c.run_id=r.id WHERE c.status='claimed' AND r.status IN ('running','pausing','stopping','handing-off')").fetchall()
        busy={r['executor'] for r in claimed if r['project_id']!=project}
        result=[]
        for row in rows:
            config=json.loads(row['details']);live=self.live.get(row['id'],{});online=time.time()-live.get('at',0)<75
            result.append({**config,'online':online,'authorized':online and project in live.get('sessions',{}),'lastHeartbeat':live.get('at'),
                'available':live.get('available',{}) if online else {},'busy':row['id'] in busy,'supported':sorted(SUPPORTED)})
        return {'profiles':result,'routing':self.routing(project),'history':self.history(project),'workflow':self.s.workflows.public(project)}
    def configure(self,project,data):
        identity=data.get('profileId');config=self.config(identity)
        if not config:raise ServiceError('Registered profile not found.',404)
        name=data.get('name');priority=data.get('priority');platforms=data.get('platforms')
        if not isinstance(name,str) or not name.strip() or len(name)>80 or type(data.get('enabled')) is not bool or type(priority) is not int or not 0<=priority<=100 or not isinstance(platforms,list) or not all(isinstance(v,str) for v in platforms) or not set(platforms)<=PLATFORMS:raise ServiceError('Use a profile name, on/off setting, priority 0–100 and supported platforms.')
        config.update(name=name.strip(),enabled=data['enabled'],priority=priority,platforms=sorted(set(platforms)))
        self.s.repository.connection.execute('UPDATE browser_profiles SET details=?,updated_at=? WHERE id=?',(compact(config),stamp(),identity))
        routing=self.routing(project);routing.setdefault('profiles',{})[identity]=config;self.write(project,ROUTING,routing)
        return {'saved':True}
    def route(self,project,data):
        routing=self.routing(project)
        if type(data.get('enabled')) is not bool:raise ServiceError('Choose whether to enable coordinated profiles.')
        preferred=data.get('preferred',{})
        if not isinstance(preferred,dict) or not set(preferred)<=SUPPORTED or any(v and (not valid_id(v) or not self.config(v)) for v in preferred.values()):raise ServiceError('Choose registered profiles for executable platforms.')
        routing.update(enabled=data['enabled'],preferred=preferred);self.write(project,ROUTING,routing)
        return {'saved':True}
    def requirements(self,stage,state):
        writer=state.get('settings',{}).get('writerPlatform','claude')
        import os
        writer_api=bool(os.getenv('ANTHROPIC_API_KEY') and os.getenv('ANTHROPIC_MODEL')) and writer=='claude'
        kind=stage['kind']
        if kind in ('story','scenes') and state.get('operations',{}).get(kind)=='done':return []
        if kind=='visual-plan' and state.get('visualPlans',{}).get(stage.get('item'))=='done':return []
        if kind in ('story','scenes','visual-plan'):return [] if writer_api else [writer]
        if kind=='audio':return [] if state.get('audio',{}).get(stage.get('item'),{}).get('status')=='done' or os.getenv('ELEVENLABS_API_KEY') else ['elevenlabs']
        if kind=='visuals':
            all_visuals=state.get('video',{})
            if all_visuals and all(v.get('status')=='done' for v in all_visuals.values()):
                if (state.get('render') or {}).get('status')=='complete':return []
                result=self.path(state['id'],'assets/visual-result_'+stage.get('item','')+'.json')
                if result.exists() and not json.loads(result.read_bytes()).get('missing'):return []
            return ['flow']+([writer] if state.get('settings',{}).get('promptRefinement',{}).get('autoEnabled') and not writer_api else [])
        return []
    def candidate(self,project,stage,state,preferred_executor=None):
        routing=self.routing(project);needed=self.requirements(stage,state)
        check_holds=set(needed)
        kind=stage['kind'];writer=state.get('settings',{}).get('writerPlatform','claude')
        if kind in ('story','scenes') and state.get('operations',{}).get(kind)!='done':check_holds.add(writer)
        if kind=='visual-plan' and state.get('visualPlans',{}).get(stage.get('item'))!='done':check_holds.add(writer)
        if kind=='audio' and state.get('audio',{}).get(stage.get('item'),{}).get('status')!='done':check_holds.add('elevenlabs')
        for platform in check_holds:
            if platform in routing.get('holds',{}):return None,'Resolve '+platform+' in the original profile before resuming; account rotation is disabled.'
        entries=state.get('audio',{}) if stage['kind']=='audio' else state.get('video',{}) if stage['kind']=='visuals' else {}
        relevant={stage.get('item')} if stage['kind']=='audio' else None
        if stage['kind']=='visuals':
            clip=self.path(project,'assets/clip-plan_'+stage.get('item','')+'.json')
            if clip.exists():
                plan=json.loads(clip.read_bytes());relevant={v['id'] for v in (plan.get('clips',[]) if isinstance(plan,dict) else plan)}
        pins={v.get('profileId') for name,v in entries.items() if (relevant is None or name in relevant) and v.get('status')=='inflight' and v.get('profileId')}
        operation=state.get('operations',{}).get(stage['kind']) if stage['kind'] in ('story','scenes') else state.get('visualPlans',{}).get(stage.get('item')) if stage['kind']=='visual-plan' else None
        if operation=='inflight':pins.add(state.get('profileOwners',{}).get(stage['kind']+':'+str(stage.get('item',''))) or preferred_executor)
        preferred={routing.get('preferred',{}).get(p) for p in needed}-{None,''}
        if len(preferred)>1:return None,'This stage requires platforms configured on different profiles. Choose one authorized profile for this stage.'
        if len(pins)>1:return None,'Multiple original profiles have submitted work in this chunk. Recover those outputs in their original profiles first.'
        if pins:preferred={p for p in pins if p}
        candidates=[]
        for value in self.public(project)['profiles']:
            if not (value['online'] and value['authorized'] and value['enabled'] and not value['busy']):continue
            if preferred and value['id'] not in preferred:continue
            if not set(needed)<=set(value['platforms'])&SUPPORTED:continue
            if any(not value['available'].get(p) for p in needed):continue
            candidates.append(value)
        candidates.sort(key=lambda v:(-v['priority'],v['id']!=preferred_executor,v['id']))
        return (candidates[0]['id'],None) if candidates else (None,('Recover submitted work in original profile '+', '.join(sorted(preferred))+'. ' if pins else '')+'Waiting for an enabled, unlocked profile with '+(', '.join(needed) or 'a live connection')+'.')
    def session(self,identity,project):
        value=self.live.get(identity,{})
        return value.get('sessions',{}).get(project) if time.time()-value.get('at',0)<75 else None
    def hold(self,project,profile,code,reason,platform):
        if code not in HOLDS:return
        routing=self.routing(project);routing.setdefault('holds',{})[platform]={'profileId':profile,'code':code,'reason':reason,'at':stamp()};self.write(project,ROUTING,routing)
    def acknowledge(self,project,data):
        identity=data.get('id');row=self.row(identity)
        if not row or not hmac.compare_digest(row['proof'],hashlib.sha256(str(data.get('proof','')).encode()).hexdigest()):raise ServiceError('Use the original profile to acknowledge availability.',403)
        routing=self.routing(project);platform=data.get('platform');hold=routing.get('holds',{}).get(platform)
        if not hold or hold['profileId']!=identity or not self.session(identity,project):raise ServiceError('Resolve this condition in its original, unlocked profile.',409)
        routing['holds'].pop(platform);self.write(project,ROUTING,routing);self.event(project,action='availability-confirmed',profile=identity,platform=platform)
        return {'saved':True}
