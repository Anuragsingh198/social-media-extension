import asyncio
from story_studio.media import Media


def test_parallel_health_polls_share_a_bounded_cached_probe():
 async def scenario():
  media=Media(None);calls=[]
  async def run(command,args):calls.append(command);await asyncio.sleep(.001);return 'version'
  media.run=run
  assert all(await asyncio.gather(*(media.health() for _ in range(8))))
  assert calls==['ffmpeg','ffprobe']
  assert await media.health() and calls==['ffmpeg','ffprobe']
 asyncio.run(scenario())


def test_stuck_health_probe_times_out_with_actionable_status(monkeypatch):
 wait_for=asyncio.wait_for
 async def short_wait(task,timeout):
  assert timeout==5
  return await wait_for(task,.005)
 monkeypatch.setattr(asyncio,'wait_for',short_wait)
 async def scenario():
  media=Media(None)
  async def stuck(*args):await asyncio.Event().wait()
  media.run=stuck
  assert not await media.health()
  assert 'timed out' in media._health_error
  assert not await media.health()  # Negative cache avoids repeatedly starting hung probes.
 asyncio.run(scenario())
