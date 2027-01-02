import {memo} from 'react';
import {Action,Card,Check,Disclosure,Field,Hint,Password,Select,TextArea} from '../components/controls';

function Connection() {
  return <Card id="connection" title="Local companion" caption="Your projects and media stay on your computer.">
    <Field id="companionToken" label="Pairing token" type="password" autoComplete="off" placeholder="Token printed by the companion"/>
    <div className="row mt-3"><Action id="btnConnect">Connect</Action><span id="connectionStatus" className="text-xs text-slate-400" role="status">Disconnected</span></div>
  </Card>;
}
function VoiceSettings() {
  return <Disclosure title="Voice and generation settings">
    <Field id="voiceId" label="ElevenLabs voice ID (API mode)" placeholder="Voice ID" type="text"/>
    <Field id="voiceLabel" label="Browser voice label (optional verification)" placeholder="Selected voice name" type="text"/>
    <TextArea id="voiceSettings" label="Voice settings JSON (API mode)" defaultValue={'{"stability":0.5,"similarity_boost":0.75}'} rows={3}/>
    <Field id="retryCount" label="Rate-limit / connection retries" type="number" min="0" max="5" defaultValue="2"/>
    <Check id="burnSubtitles" defaultChecked>Include synchronized subtitles</Check>
    <Check id="reuseCharacters">Reuse saved character and style references</Check>
    <Action id="btnSaveSettings">Save project settings</Action>
  </Disclosure>;
}
function Project() {
  return <Card id="project" title="Your project" caption="Open a saved project to continue from its checkpoint, or start a new story.">
    <div className="space-y-4">
      <Select id="projectSelect" label="Saved project"><option value="">New project</option></Select>
      <Field id="studioTitle" label="Project title" placeholder="Give your story a name" type="text"/>
      <Password id="projectPassword" labelId="projectPasswordLabel" label="New project password" autoComplete="new-password" placeholder="At least 12 characters"/>
      <div className="row"><Action id="btnCreateProject">Create project</Action><Action id="btnUnlockProject" hidden>Unlock selected project</Action>
        <Action id="btnProtectProject" hidden>Set password for selected project</Action><Action id="btnLockProject" hidden>Lock project</Action></div>
      <Hint id="accessStatus">Select an existing project to unlock it, or create a new project.</Hint>
      <TextArea id="studioIdea" label="Story description" placeholder="Topic, language, tone, audience and desired length" rows={5}/>
      <div id="newProjectLength">
        <Select id="videoLengthPreset" label="Video length (new project)" defaultValue="medium"><option value="short">Short · 1 minute</option><option value="medium">Mid-length · 5 minutes</option><option value="long">Long · 10–15 minutes</option><option value="custom">Custom minutes</option></Select>
        <div id="customVideoLength" hidden><Field id="videoLengthMinutes" label="Custom length in minutes" type="number" min="0.5" max="180" step="0.5" defaultValue="10"/></div>
        <Hint>Narration target; actual duration depends on the voice. Shorts default to 9:16. Length is saved when the project is created.</Hint>
      </div>
      <Hint id="savedVideoLength"/>
      <div className="grid2"><Select id="studioRatio" label="Aspect ratio"><option>16:9</option><option>9:16</option><option>1:1</option></Select>
        <Field id="clipSeconds" label="Expected clip length (sec)" type="number" min="1" max="10" defaultValue="10"/></div>
      <div className="grid2"><Select id="visualMode" label="Visuals"><option value="video">Video</option><option value="image">Images</option><option value="mixed">Mixed</option></Select>
        <Field id="visualSeconds" label="Seconds per visual" type="number" min="2" max="10" defaultValue="10"/></div>
      <VoiceSettings/>
    </div>
  </Card>;
}
function Execution() {
  return <Card id="execution" title="Production" caption="Generate your story, narration and connected visuals.">
    <div className="space-y-3">
      <Action id="btnRunAll" className="primary w-full">Run / resume project</Action>
      <div className="grid2"><Action id="btnPause">Pause</Action><Action id="btnStop" className="danger">Stop</Action></div>
      <div className="row"><Action id="btnExecutionStatus">Check execution</Action><Action id="btnRequestPause">Request pause</Action></div>
      <Hint id="executionStatus"/>
      <Hint id="mediaStatus">Ready.</Hint>
      <Disclosure title="Continue from another profile"><Action id="btnTakeover">Switch to this profile and resume</Action>
        <Hint>Stops the other local session, saves its checkpoint and resumes here after the lock is released.</Hint></Disclosure>
      <section id="finalPreview" hidden className="rounded-xl border border-teal-700/40 bg-teal-950/20 p-3">
        <h3 className="mb-3 font-semibold text-teal-200">Finished video</h3><Action id="btnPreviewFinal">Watch video</Action>
        <video id="finalPlayer" controls playsInline preload="none" hidden className="mt-3 max-h-[55vh] w-full rounded-lg bg-black"/>
        <a id="finalDownload" hidden download="final.mp4" className="mt-3 inline-block">Save video</a><Hint id="previewStatus"/>
      </section>
    </div>
  </Card>;
}
function Cloud() {
  return <Card id="cloud" title="Continue on another device" caption="Optional MongoDB and Cloudflare R2 sync. Your local files remain available.">
    <Disclosure title="Cloud backup and restore">
      <Hint>Configure the companion .env file on each device. Your project password protects the uploaded files.</Hint>
      <div className="row"><Action id="btnCloudStatus">Check cloud connection</Action><Action id="btnCloudList">List cloud projects</Action></div>
      <div className="row"><Action id="btnCloudLink">Back up selected project to cloud</Action><Action id="btnCloudSync">Sync selected project</Action></div>
      <Select id="cloudProjectSelect" label="Cloud project"><option value="">Choose a cloud project</option></Select>
      <Password id="cloudPassword" label="Cloud project password" autoComplete="current-password"/>
      <div className="row"><Action id="btnCloudRestore">Restore to this device</Action><Action id="btnCloudRefresh">Refresh selected local project from cloud</Action></div>
      <Hint>Stop and sync the first device before resuming elsewhere. Refresh preserves a local backup and refuses conflicting edits.</Hint>
      <Hint id="cloudStatus">Cloud sync is optional. Existing projects continue to use local storage until you choose to back them up.</Hint>
    </Disclosure>
  </Card>;
}
function Recovery() {
  return <Card id="recovery" title="Recovery"><Disclosure title="Recover an interrupted task">
    <Action id="btnFindInterruptedVisual">Find next interrupted visual</Action>
    <Field id="retryId" label="Interrupted item ID" type="text" placeholder="chunk_001"/>
    <Action id="btnRetry">Reset item for retry</Action>
    <Field id="recoveryImage" label="Existing Flow image for this item" type="file" accept="image/png,image/jpeg,image/webp"/>
    <Action id="btnImportImage">Import image for this item</Action>
    <Field id="recoveryVideo" label="Existing Flow video for this item" type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"/>
    <Action id="btnImportVideo">Import video for this item</Action>
    <Field id="recoveryAudio" label="Existing ElevenLabs audio file" type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg,.webm"/>
    <Action id="btnImportAudio">Import for this chunk</Action>
    <Field id="versionNumber" label="ElevenLabs version number for this chunk" type="number" min="1" placeholder="Version number"/>
    <Action id="btnRecoverVersion">Download selected version</Action>
  </Disclosure></Card>;
}
function Prompts() {
  return <Card id="prompts" title="Master prompts"><Disclosure title="Edit generation prompts">
    <TextArea id="storyPrompt" label="Story generation" rows={8}/><TextArea id="scenePrompt" label="Scene and chunk generation" rows={8}/>
    <TextArea id="visualPrompt" label="Visual shot generation" rows={8}/><Action id="btnSavePrompts">Save master prompts</Action>
  </Disclosure></Card>;
}
function Assets() {
  return <Card id="assets" title="Project assets"><div className="space-y-3"><Disclosure title="Optional audio assets">
    <Field id="musicFile" label="Background music file" type="file" accept="audio/*"/>
    <Field id="musicVolume" label="Music volume (0–0.3)" type="number" min="0" max="0.3" step="0.01" defaultValue="0.08"/>
    <Field id="sfxFile" label="Sound effect at start" type="file" accept="audio/*"/><Action id="btnSaveAssets">Save project audio assets</Action>
    </Disclosure><Disclosure title="Project reference images"><Field id="referenceFiles" label="Reference images" type="file" accept="image/png,image/jpeg,image/webp" multiple/>
    <Action id="btnSaveReferences">Save references to project</Action></Disclosure></div></Card>;
}
// This mounted subtree remains stable while existing workflow adapters own field values,
// native event handlers and preview children. React owns layout and the new progress UI.
export const Workspace=memo(function Workspace() {
  return <main id="storyStudio"><Connection/><Project/><Execution/>
    <Card id="timeline" title="Visual timeline"><Disclosure id="visualReview" title="Generated visuals">
      <Hint>Generated visuals in narration order.</Hint><div id="visualRows"/>
    </Disclosure></Card><Recovery/><Prompts/><Assets/><Cloud/>
    <Card id="activity" title="Activity"><div className="mb-2 flex items-center justify-between"><span className="text-xs text-slate-400">Studio log</span>
      <Action id="clearStudioLog" className="ghost">Clear</Action></div><div id="studioLog" role="log" aria-live="polite" aria-relevant="additions text"/></Card>
  </main>;
});
