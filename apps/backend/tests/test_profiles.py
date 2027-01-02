import asyncio
import json
import time

import pytest
from test_cloud import remote,device,populate,PASSWORD
from story_studio.storage import ServiceError


def test_profiles_route_stages_atomically_without_replaying_claimed_work(tmp_path):
 async def scenario():
  app,_,_=remote();s=await device(tmp_path,app)
  try:
   key,state,files=await populate(s);session=s.access.issue('saved-project',key)['session']
   for identity,platform in [('writer','claude'),('voice','elevenlabs'),('visual','flow')]:
    s.profiles.heartbeat({'id':identity,'proof':identity*16,'available':{platform:1},'projects':[{'id':'saved-project','session':session}]})
    s.profiles.configure('saved-project',{'profileId':identity,'name':identity,'enabled':True,'priority':50,'platforms':[platform]})
   s.profiles.route('saved-project',{'enabled':True,'preferred':{}})
   state['operations']={'story':'pending','scenes':'pending'};state['audio']={}
   s.repository.save_checkpoint('saved-project',json.dumps(state).encode())
   await s.workflows.start('saved-project','visual',session,key)
   await s.workflows.tick()
   assert s.workflows.public('saved-project')['executor']=='writer'
   # Task delivery is committed once, even when another claimant races.
   a,b=await asyncio.gather(s.workflows.claim('saved-project','writer',session),s.workflows.claim('saved-project','writer',session))
   assert sum(bool(v.get('command')) for v in (a,b))==1
   delivered=a if a.get('command') else b
   assert delivered['coordinated']
   with pytest.raises(ServiceError,match='Submitted work'):
    await s.workflows.reassign('saved-project','voice')
   await s.workflows.complete('saved-project','writer',delivered['command']['id'],True,{},None)
   await s.workflows.tick();next_task=await s.workflows.claim('saved-project','writer',session)
   await s.workflows.complete('saved-project','writer',next_task['command']['id'],True,{'chunks':['chunk_001']},None)
   queue=s.workflows.get('saved-project')['queue']
   assert {'kind':'visual-plan','item':'chunk_001'} in queue
   await s.workflows.tick();assert s.workflows.public('saved-project')['executor']=='voice'
   audio=await s.workflows.claim('saved-project','voice',session)
   await s.workflows.complete('saved-project','voice',audio['command']['id'],False,None,'Insufficient credits','FLOW_CREDITS')
   assert s.profiles.routing('saved-project')['holds']['elevenlabs']['profileId']=='voice'
   target,reason=s.profiles.candidate('saved-project',{'kind':'audio','item':'chunk_001'},state,'writer')
   assert target is None and 'original profile' in reason
   with pytest.raises(ServiceError):s.profiles.acknowledge('saved-project',{'id':'writer','proof':'writer'*16,'platform':'elevenlabs'})
   s.profiles.acknowledge('saved-project',{'id':'voice','proof':'voice'*16,'platform':'elevenlabs'})
   assert not s.profiles.routing('saved-project')['holds']
   for name in ('audio/chunk_001.wav','images/scene_001.png'):
    assert s.files.safe_file('projects/saved-project/'+name).read_bytes()==files[name]
  finally:await s.close()
 asyncio.run(scenario())


def test_profile_proofs_staleness_and_uncertain_origin_are_preserved(tmp_path):
 async def scenario():
  app,_,_=remote();s=await device(tmp_path,app)
  try:
   key,state,_=await populate(s);session=s.access.issue('saved-project',key)['session']
   for identity in ('a','b'):
    s.profiles.heartbeat({'id':identity,'proof':identity*40,'available':{'flow':1},'projects':[{'id':'saved-project','session':session}]})
    s.profiles.configure('saved-project',{'profileId':identity,'name':identity,'enabled':True,'priority':50,'platforms':['flow']})
   with pytest.raises(ServiceError,match='another installation'):
    s.profiles.heartbeat({'id':'a','proof':'wrong'*10})
   s.profiles.route('saved-project',{'enabled':True,'preferred':{}})
   state['video']={'shot':{'status':'inflight','profileId':'a'}}
   s.files.write('projects/saved-project/assets/clip-plan_c.json',b'{"clips":[{"id":"shot"}]}')
   s.profiles.live['a']['at']=time.time()-100
   target,reason=s.profiles.candidate('saved-project',{'kind':'visuals','item':'c'},state,'b')
   assert target is None  # The live second profile cannot duplicate A's submission.
   state['video']['shot']['status']='done'
   assert s.profiles.candidate('saved-project',{'kind':'visuals','item':'c'},state,'b')[0]=='b'
   public=json.dumps(s.profiles.public('saved-project'))
   assert session not in public and 'proof' not in public
  finally:await s.close()
 asyncio.run(scenario())


def test_profile_routing_history_restores_without_shared_sessions_or_cookies(tmp_path):
 async def scenario():
  app,_,_=remote();s=await device(tmp_path/'a',app);other=await device(tmp_path/'b',app)
  try:
   key,state,files=await populate(s);session=s.access.issue('saved-project',key)['session']
   s.profiles.heartbeat({'id':'registered','proof':'private-installation-proof'*3,'available':{'claude':1},'projects':[{'id':'saved-project','session':session}]})
   s.profiles.configure('saved-project',{'profileId':'registered','name':'Writing profile','enabled':True,'priority':70,'platforms':['claude']})
   s.profiles.route('saved-project',{'enabled':True,'preferred':{'claude':'registered'}})
   s.profiles.event('saved-project',action='assigned',profile='registered',stage={'kind':'story'})
   linked=await s.cloud.link('saved-project',key)
   await other.cloud.restore(linked['cloudId'],PASSWORD)
   assert other.profiles.routing('saved-project')==s.profiles.routing('saved-project')
   assert other.profiles.history('saved-project')==s.profiles.history('saved-project')
   assert not other.profiles.live  # Only new local heartbeats establish execution authority.
   assert other.files.safe_file('projects/saved-project/audio/chunk_001.wav').read_bytes()==files['audio/chunk_001.wav']
   snapshot=json.dumps(other.context.capture('saved-project',persist=False))
   assert session not in snapshot and 'private-installation-proof' not in snapshot
  finally:await s.close();await other.close()
 asyncio.run(scenario())


def test_official_api_rate_limits_do_not_bypass_project_holds(tmp_path,monkeypatch):
 monkeypatch.setenv('ANTHROPIC_API_KEY','synthetic-key');monkeypatch.setenv('ANTHROPIC_MODEL','synthetic-model')
 async def scenario():
  app,_,_=remote();s=await device(tmp_path,app)
  try:
   key,state,_=await populate(s);session=s.access.issue('saved-project',key)['session'];state['operations']['story']='pending'
   s.profiles.heartbeat({'id':'p','proof':'p'*40,'available':{},'projects':[{'id':'saved-project','session':session}]})
   s.profiles.route('saved-project',{'enabled':True,'preferred':{}})
   s.profiles.hold('saved-project','p','RATE_LIMIT','Wait for the provider window.','claude')
   assert s.profiles.requirements({'kind':'story'},state)==[]
   target,reason=s.profiles.candidate('saved-project',{'kind':'story'},state,'p')
   assert target is None and 'original profile' in reason
  finally:await s.close()
 asyncio.run(scenario())


def test_handoff_cannot_discard_a_provider_rate_limit_receipt(tmp_path):
 async def scenario():
  app,_,_=remote();s=await device(tmp_path,app)
  try:
   key,state,_=await populate(s);session=s.access.issue('saved-project',key)['session'];state['operations']['story']='pending'
   s.repository.save_checkpoint('saved-project',json.dumps(state).encode())
   s.profiles.heartbeat({'id':'original','proof':'p'*40,'available':{'claude':1},'projects':[{'id':'saved-project','session':session}]})
   await s.workflows.start('saved-project','original',session,key);await s.workflows.tick()
   delivered=await s.workflows.claim('saved-project','original',session)
   await s.workflows.control('saved-project','handoff')
   await s.workflows.complete('saved-project','original',delivered['command']['id'],False,None,'Rate limit reached','RATE_LIMIT')
   assert s.profiles.routing('saved-project')['holds']['claude']['profileId']=='original'
   if s.workflows.finalizers:await asyncio.gather(*list(s.workflows.finalizers))
   assert s.workflows.public('saved-project')['status']=='paused'
  finally:await s.close()
 asyncio.run(scenario())
