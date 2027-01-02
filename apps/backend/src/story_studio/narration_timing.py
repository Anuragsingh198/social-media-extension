"""Create timed narration copies before any visuals exist; original media is retained."""
import hashlib
import json
import math
import secrets
import shutil

from .cloud.contracts import canonical, sha
from .storage import ServiceError, atomic, read_json, valid_id


async def fit_narration(service, project, sources, guard):
    checkpoint = service.repository.checkpoint(project)
    state = json.loads(checkpoint)
    target = state.get('videoLength')
    from .video_length import validate_creation_length
    validate_creation_length(state, state)
    if not target:
        raise ServiceError('This project has no saved narration target.')
    if state.get('video'):
        raise ServiceError('Visual work already exists. Keep its established audio timing.', 409)
    if not isinstance(sources, list) or not 0 < len(sources) <= 1000:
        raise ServiceError('Choose the ordered narration chunks.')
    entries, seen = [], set()
    for source in sources:
        identity = source.get('id')
        entry = state.get('audio', {}).get(identity, {})
        if not valid_id(identity) or identity in seen or entry.get('status') != 'done' or source.get('file') != entry.get('file'):
            raise ServiceError('Saved narration changed. Reload its checkpoint before fitting.', 409)
        seen.add(identity)
        name = entry['file']
        if not name.startswith('audio/'):
            raise ServiceError('Narration must be a project audio file.')
        path = service.files.safe_file('projects/'+project+'/'+name)
        info = await service.media.probe(path)
        if 'audio' not in info['streams']:
            raise ServiceError('Narration chunk contains no audio.')
        with path.open('rb') as stream:
            checksum = hashlib.file_digest(stream, 'sha256').hexdigest()
        entries.append({'id': identity, 'file': name, 'base': entry.get('base', identity), 'duration': info['duration'], 'sha256': checksum})
    total = sum(entry['duration'] for entry in entries)
    desired = min(target['maxSeconds'], max(target['minSeconds'], total))
    if abs(desired-total) < .01:
        return {'unchanged': True, 'duration': total}
    tempo = total/desired
    if not math.isfinite(tempo) or not .8 <= tempo <= 1.25:
        raise ServiceError(f'Narration is {total:.2f}s against the selected {desired:.2f}s. This needs too much speed adjustment. Review the script or import revised narration before creating visuals. Original audio is retained.', 409)
    identity = sha(canonical({'sources': entries, 'target': target, 'duration': desired}))[:20]
    receipt_path = service.files.safe_file('projects/'+project+'/assets/narration-fit_'+identity+'.json')
    receipt = read_json(receipt_path, None)
    if receipt and receipt.get('target') == target and len(receipt.get('chunks', [])) == len(entries):
        valid = True
        for output, source in zip(receipt['chunks'], entries):
            path = service.files.safe_file('projects/'+project+'/'+output['file'])
            if output.get('sourceSha256') != source['sha256'] or not path.exists():
                valid = False
                break
            with path.open('rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() != output.get('sha256'):
                    valid = False
                    break
        if valid:
            await guard()
            if service.repository.checkpoint(project) != checkpoint:
                raise ServiceError('Project changed while recovering timed narration.', 409)
            return receipt
    work = service.files.safe_file('projects/'+project+'/audio/.work-fit-'+secrets.token_hex(8)+'/placeholder.wav').parent
    work.mkdir(parents=True, mode=0o700)
    outputs = []
    try:
        for index, entry in enumerate(entries):
            base = 'timed_'+entry['id']+'_'+identity
            file = 'audio/'+base+'.wav'
            temporary = work/(str(index)+'.wav')
            seconds = entry['duration']/total*desired
            await service.media.run('ffmpeg', ['-v','error','-y','-i',service.files.safe_file('projects/'+project+'/'+entry['file']),
                '-af',f'atempo={tempo:.12g},apad,atrim=duration={seconds:.12g}', '-ar','48000','-ac','1','-c:a','pcm_s16le',temporary])
            info = await service.media.probe(temporary)
            if abs(info['duration']-seconds) > .02:
                raise ServiceError('Timed narration verification failed. Original audio is retained.')
            outputs.append({**entry, 'sourceFile': entry['file'], 'sourceBase': entry['base'], 'sourceDuration': entry['duration'], 'sourceSha256': entry['sha256'],
                'file': file, 'base': base, 'duration': info['duration'], 'temporary': temporary})
        # Recheck execution ownership and source bytes before publishing new copies.
        await guard()
        if service.repository.checkpoint(project) != checkpoint:
            raise ServiceError('Project changed during narration fitting. Original audio is retained.', 409)
        for entry in entries:
            with service.files.safe_file('projects/'+project+'/'+entry['file']).open('rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() != entry['sha256']:
                    raise ServiceError('Source narration changed during fitting.', 409)
        for output in outputs:
            raw = output.pop('temporary').read_bytes()
            output['sha256'] = sha(raw)
            path = service.files.safe_file('projects/'+project+'/'+output['file'])
            if path.exists() and path.read_bytes() != raw:
                raise ServiceError('A different timed narration file already exists. Both copies are retained.', 409)
            if not path.exists():
                atomic(path, raw)
            alignment = read_json(service.files.safe_file('projects/'+project+'/subtitles/'+output['sourceBase']+'-alignment.json'), None)
            if isinstance(alignment, dict):
                scaled = dict(alignment)
                ratio = output['duration']/output['sourceDuration']
                for key in ('character_start_times_seconds','character_end_times_seconds'):
                    if isinstance(scaled.get(key), list):
                        scaled[key] = [min(output['duration'], max(0, value*ratio)) for value in scaled[key]]
                atomic(service.files.safe_file('projects/'+project+'/subtitles/'+output['base']+'-alignment.json'), canonical(scaled))
        result = {'version': 1, 'target': target, 'sourceDuration': total, 'duration': sum(v['duration'] for v in outputs),
            'tempo': tempo, 'pitchPreserved': True, 'chunks': outputs}
        atomic(receipt_path, canonical(result))
        return result
    finally:
        shutil.rmtree(work, ignore_errors=True)
