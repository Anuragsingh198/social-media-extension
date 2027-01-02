"""Versioned prompt registry and cloud project context. No media is rewritten here."""
import copy
import json
import re

from .cloud.contracts import canonical, sha
from .repository import stamp
from .storage import ServiceError, read_json, REPOSITORY

REGISTRY = 'assets/prompt-registry.json'
UNSET = object()
CORE = {'story': 'story-generation.md', 'scenes': 'scene-generation.md', 'visuals': 'visual-generation.md'}


class ProjectContext:
    def __init__(self, service):
        self.service = service
        self.files = service.files

    def path(self, project, name):
        return self.files.safe_file('projects/'+project+'/'+name)

    def valid_name(self, name):
        if not isinstance(name, str) or not re.fullmatch('[a-zA-Z][a-zA-Z0-9_-]{0,63}\\.md', name):
            raise ServiceError('Use a short prompt name ending in .md.')
        return name

    def read_registry(self, project):
        value = read_json(self.path(project, REGISTRY), {'format': 1, 'prompts': {}, 'bindings': {}, 'events': []})
        if value.get('format') != 1 or not all(isinstance(value.get(key), dict) for key in ('prompts', 'bindings')):
            raise ServiceError('Prompt registry needs review. Original files are retained.')
        return value

    def save_registry(self, project, registry):
        raw = canonical(registry)
        if len(raw) > 8*1024*1024:
            raise ServiceError('Prompt history exceeds its current limit. Existing history is retained.')
        path = self.path(project, REGISTRY)
        if not path.exists() or path.read_bytes() != raw:
            self.files.write('projects/'+project+'/'+REGISTRY, raw)
            self.service.repository.register_file(project, 'projects/'+project+'/'+REGISTRY, raw)

    def register(self, registry, name, content, source='edit'):
        self.valid_name(name)
        if not isinstance(content, str) or len(content.encode()) > 128*1024:
            raise ServiceError('Prompt content must be text no larger than 128 KiB.')
        identity = sha(canonical({'name': name, 'content': content}))
        prompt = registry['prompts'].setdefault(name, {'active': None, 'versions': [], 'archived': False})
        if not any(version['id'] == identity for version in prompt['versions']):
            prompt['versions'].append({'id': identity, 'version': len(prompt['versions'])+1, 'content': content, 'created': stamp(), 'source': source})
        if prompt['active'] != identity or prompt.get('archived'):
            registry['events'].append({'at': stamp(), 'name': name, 'version': identity, 'action': source})
        prompt.update(active=identity, archived=False)
        return identity

    def defaults(self):
        values = {}
        for path in sorted((self.files.root/'prompts').glob('*.md')):
            if not path.is_symlink():
                self.valid_name(path.name)
                values[path.name] = path.read_text(encoding='utf-8')
        values.setdefault('scene-prompt-refinement.md',(REPOSITORY/'companion/defaults/scene-prompt-refinement.md').read_text(encoding='utf-8'))
        return values

    def import_prompts(self, project, persist=True):
        registry = self.read_registry(project)
        registry.setdefault('defaults', self.defaults())
        registry['defaults'].setdefault('scene-prompt-refinement.md',self.defaults()['scene-prompt-refinement.md'])
        directory = self.path(project, 'prompts/placeholder.md').parent
        for path in sorted(directory.glob('*.md')):
            if not path.is_symlink() and not registry['prompts'].get(path.name, {}).get('archived'):
                self.register(registry, path.name, path.read_text(encoding='utf-8'), 'file-import')
        for name, text in registry['defaults'].items():
            if name not in registry['prompts']:
                self.register(registry, name, text, 'default-import')
        if persist:
            self.save_registry(project, registry)
        return registry

    def active_version(self, registry, name):
        prompt = registry['prompts'][name]
        return next(version for version in prompt['versions'] if version['id'] == prompt['active'])

    def edit(self, project, name, content, expected=UNSET, source='edit'):
        self.valid_name(name)
        registry = self.import_prompts(project)
        previous = registry['prompts'].get(name, {}).get('active')
        if expected is not UNSET and expected != previous:
            raise ServiceError('This prompt changed in another session. Reload its history before editing.', 409)
        self.register(registry, name, content, source)
        # Preserve the previous version before replacing the compatibility file.
        self.save_registry(project, registry)
        self.files.write('projects/'+project+'/prompts/'+name, content.encode())
        self.service.repository.register_file(project, 'projects/'+project+'/prompts/'+name, content.encode())
        return self.active_version(registry, name)

    def activate(self, project, name, identity, expected=UNSET):
        registry = self.import_prompts(project)
        prompt = registry['prompts'].get(self.valid_name(name))
        version = next((entry for entry in (prompt or {}).get('versions', []) if entry['id'] == identity), None)
        if not version:
            raise ServiceError('Prompt version not found.', 404)
        return self.edit(project, name, version['content'], expected, 'restore-version')

    def archive(self, project, name):
        registry = self.import_prompts(project)
        self.valid_name(name)
        if name in set(CORE.values()) | {'scene-prompt-refinement.md'}:
            raise ServiceError('Generation prompts cannot be deleted. Restore a version or default instead.', 409)
        if name not in registry['prompts']:
            raise ServiceError('Prompt not found.', 404)
        if any(name in binding['prompts'] for binding in registry['bindings'].values()):
            raise ServiceError('This prompt is referenced by generation history and cannot be deleted.', 409)
        registry['prompts'][name]['archived'] = True
        registry['events'].append({'at': stamp(), 'name': name, 'action': 'archive'})
        self.save_registry(project, registry)
        return {'archived': True}

    def before_checkpoint(self, project, raw):
        state = json.loads(raw)
        row = self.service.repository.row(project)
        previous = json.loads(bytes(row['checkpoint'])) if row and row['checkpoint'] else {}
        transitions = []
        for task, status in state.get('operations', {}).items():
            if task in CORE and status == 'inflight' and previous.get('operations', {}).get(task) != 'inflight':
                transitions.append((task, task))
        for kind, field in [('audio', 'audio'), ('visual', 'video')]:
            for task, entry in state.get(field, {}).items():
                if entry.get('status') == 'inflight' and previous.get(field, {}).get(task, {}).get('status') != 'inflight':
                    transitions.append((task, kind))
        for task, status in state.get('visualPlans', {}).items():
            if status == 'inflight' and previous.get('visualPlans', {}).get(task) != 'inflight':
                transitions.append(('visuals_'+task, 'visuals'))
        if not transitions:
            return
        registry = self.import_prompts(project)
        for task, kind in transitions:
            attempt = state.get('attempts', {}).get(task, 1)
            base = identity = task+':'+str(attempt)
            submission = 1
            while identity in registry['bindings']:
                submission += 1
                identity = base+':'+str(submission)
            names = [CORE[kind]] if kind in CORE else []
            registry['bindings'][identity] = {'task': task, 'attempt': attempt, 'recorded': stamp(),
                'prompts': {name: registry['prompts'][name]['active'] for name in names if name in registry['prompts']},
                'settings': copy.deepcopy(state.get('settings', {})), 'evidence': 'checkpoint-before-generation'}
            if state.get('videoLength'):
                registry['bindings'][identity]['videoLength'] = copy.deepcopy(state['videoLength'])
            if kind == 'visual':
                # Flow consumes a saved generated shot, rather than the current Claude template.
                # Follow that shot's planner provenance, which may predate prompt edits.
                for path in self.path(project, 'assets/placeholder.json').parent.glob('clip-plan_*.json'):
                    if path.is_symlink():
                        continue
                    clips = read_json(path, [])
                    if isinstance(clips,dict):clips=clips.get('clips',[])
                    clip = next((entry for entry in clips if isinstance(entry, dict) and entry.get('id') == task), None) if isinstance(clips, list) else None
                    if not clip:
                        continue
                    chunk = path.stem.removeprefix('clip-plan_')
                    planners = [binding for binding in registry['bindings'].values() if binding['task'] == 'visuals_'+chunk]
                    if planners:
                        registry['bindings'][identity]['prompts'] = copy.deepcopy(max(planners, key=lambda entry:entry['recorded'])['prompts'])
                    registry['bindings'][identity]['generatedPrompt'] = {'path': 'assets/'+path.name,
                        'clip': task, 'sha256': sha((state['video'][task].get('promptOverride') or state['video'][task].get('prompt') or clip.get('prompt', '')).encode()),
                        'repairVersion':state['video'][task].get('promptVersion')}
                    break
        self.save_registry(project, registry)

    def capture(self, project, persist=True):
        state = json.loads(self.service.repository.checkpoint(project))
        registry = self.import_prompts(project, persist)
        if persist:
            # Freeze inherited generation templates before publishing a cloud revision.
            # Never replace an existing project customization.
            for name in [*CORE.values(),'scene-prompt-refinement.md']:
                if name in registry['prompts'] and not self.path(project, 'prompts/'+name).exists():
                    raw = self.active_version(registry, name)['content'].encode()
                    self.files.write('projects/'+project+'/prompts/'+name, raw)
                    self.service.repository.register_file(project, 'projects/'+project+'/prompts/'+name, raw)
        documents = {}
        directory = self.path(project, 'assets/placeholder.json').parent
        for path in sorted(directory.glob('*.json')):
            if path.name == 'prompt-registry.json' or path.is_symlink():
                continue
            if path.stat().st_size > 8*1024*1024:
                raise ServiceError('Structured project document exceeds the context limit: '+path.name)
            try:
                documents['assets/'+path.name] = json.loads(path.read_bytes())
            except ValueError:
                continue  # Original files stay available in the verified R2 snapshot.
        scene_file = self.path(project, 'scenes.md')
        if scene_file.exists():
            match = re.search(r'```flow-scenes-json\s*([\s\S]*?)```', scene_file.read_text(encoding='utf-8'))
            if match:
                try:
                    documents['scenePlan'] = json.loads(match[1])
                except ValueError:
                    pass
        return {'format': 1, 'project': project, 'state': state, 'prompts': registry,
            'documents': documents, 'defaults': registry['defaults'], 'access': self.service.access.record(project)}

    def verify_prompts(self, project, context):
        registry = context['prompts']
        for name, prompt in registry['prompts'].items():
            self.valid_name(name)
            if not prompt.get('archived'):
                version = self.active_version(registry, name)
                if sha(canonical({'name': name, 'content': version['content']})) != version['id']:
                    raise ServiceError('Prompt version checksum mismatch.')
                path = self.path(project, 'prompts/'+name)
                if path.exists() and path.read_text(encoding='utf-8') != version['content']:
                    raise ServiceError('MongoDB prompt and its verified cache disagree. Synchronize before resuming.', 409)
        if self.read_registry(project) != registry:
            raise ServiceError('MongoDB prompt history and its verified cache disagree.', 409)
