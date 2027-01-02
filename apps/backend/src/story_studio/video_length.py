"""Creation-only narration targets; actual audio timing remains authoritative."""
from .storage import ServiceError


def validate_creation_length(previous, incoming):
    value = incoming.get('videoLength')
    if previous is not None and previous.get('videoLength') != value:
        raise ServiceError('Video length can only be selected when creating a new project.', 409)
    if value is None:
        return  # Legacy projects retain their original behavior and checkpoint format.
    if not isinstance(value, dict) or value.get('version') != 1:
        raise ServiceError('Invalid video length configuration.')
    fields = ('minSeconds', 'maxSeconds', 'targetSeconds')
    if any(type(value.get(key)) is not int for key in fields):
        raise ServiceError('Video length must use whole seconds.')
    ranges = {'short': (60, 60, 60), 'medium': (300, 300, 300), 'long': (600, 900, 750)}
    if not isinstance(value.get('preset'), str):
        raise ServiceError('Choose a valid video length preset.')
    expected = ranges.get(value.get('preset'))
    if value.get('preset') == 'custom' and 30 <= value['targetSeconds'] <= 10800:
        expected = (value['targetSeconds'],)*3
    if expected != tuple(value[key] for key in fields):
        raise ServiceError('Choose a valid preset or a custom length of 0.5–180 minutes.')
