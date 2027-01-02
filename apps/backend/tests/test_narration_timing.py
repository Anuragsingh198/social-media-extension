import asyncio
import hashlib
import json

import pytest

from story_studio.narration_timing import fit_narration
from story_studio.storage import ServiceError
from test_cloud import device, remote, PASSWORD


def test_timed_audio_copies_alignment_and_mongodb_restore_preserve_sources(tmp_path):
    async def scenario():
        app, _, _ = remote()
        a, b = await device(tmp_path/'a',app), await device(tmp_path/'b',app)
        try:
            created=await a.access.create('timed-story',PASSWORD)
            key=a.access.sessions[created['session']]['key']
            prefix='projects/timed-story/'
            for identity in ('one','two'):
                path=a.files.safe_file(prefix+'audio/'+identity+'.wav');path.parent.mkdir(parents=True,exist_ok=True)
                await a.media.run('ffmpeg',['-v','error','-y','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','13.5','-ac','1',path])
                a.files.write(prefix+'subtitles/'+identity+'-alignment.json',json.dumps({'characters':['a'],'character_start_times_seconds':[1],'character_end_times_seconds':[12]}).encode())
            target={'version':1,'preset':'custom','minSeconds':30,'maxSeconds':30,'targetSeconds':30}
            state={'id':'timed-story','version':1,'title':'Timing check','settings':{},'videoLength':target,'video':{},'operations':{},
                'audio':{v:{'status':'done','file':'audio/'+v+'.wav','base':v,'duration':13.5} for v in ('one','two')}}
            a.repository.save_checkpoint('timed-story',json.dumps(state).encode())
            original={v:a.files.safe_file(prefix+'audio/'+v+'.wav').read_bytes() for v in ('one','two')}
            async def guard():pass
            too_long={**state,'videoLength':{'version':1,'preset':'short','minSeconds':60,'maxSeconds':60,'targetSeconds':60}}
            a.repository.save_checkpoint('timed-story',json.dumps(too_long).encode())
            with pytest.raises(ServiceError,match='too much speed adjustment'):
                await fit_narration(a,'timed-story',[{'id':v,'file':'audio/'+v+'.wav'} for v in ('one','two')],guard)
            a.repository.save_checkpoint('timed-story',json.dumps(state).encode())
            fitted=await fit_narration(a,'timed-story',[{'id':v,'file':'audio/'+v+'.wav'} for v in ('one','two')],guard)
            assert abs(fitted['duration']-30)<.001 and fitted['tempo']==.9
            reused=await fit_narration(a,'timed-story',[{'id':v,'file':'audio/'+v+'.wav'} for v in ('one','two')],guard)
            assert reused==fitted
            for entry in fitted['chunks']:
                assert a.files.safe_file(prefix+entry['sourceFile']).read_bytes()==original[entry['id']]
                assert hashlib.sha256(a.files.safe_file(prefix+entry['file']).read_bytes()).hexdigest()==entry['sha256']
                alignment=json.loads(a.files.safe_file(prefix+'subtitles/'+entry['base']+'-alignment.json').read_bytes())
                assert alignment['character_end_times_seconds'][0]==pytest.approx(12/.9)
                state['audio'][entry['id']].update(file=entry['file'],base=entry['base'],duration=entry['duration'],sourceFile=entry['sourceFile'])
            state['narrationFit']=fitted
            a.repository.save_checkpoint('timed-story',json.dumps(state).encode())
            linked=await a.cloud.link('timed-story',key)
            await b.cloud.restore(linked['cloudId'],PASSWORD)
            restored=json.loads(b.repository.checkpoint('timed-story'))
            assert restored['narrationFit']==fitted
            for entry in fitted['chunks']:
                assert b.files.safe_file(prefix+entry['sourceFile']).read_bytes()==original[entry['id']]
                assert b.files.safe_file(prefix+entry['file']).read_bytes()==a.files.safe_file(prefix+entry['file']).read_bytes()
            # An already generated visual freezes the established timing.
            state['video']={'shot':{'status':'inflight','kind':'video'}}
            b.repository.save_checkpoint('timed-story',json.dumps(state).encode())
            with pytest.raises(ServiceError,match='Visual work already exists'):
                await fit_narration(b,'timed-story',[{'id':'one','file':state['audio']['one']['file']}],guard)
        finally:
            await a.close();await b.close()
    asyncio.run(scenario())
