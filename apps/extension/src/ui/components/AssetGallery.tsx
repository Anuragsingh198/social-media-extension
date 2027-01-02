import {useEffect,useRef,useState} from 'react';
import {Action} from './controls';
export type AssetRow={path:string;type?:string;bytes:number;sync?:string;tasks?:{id:string;status?:string}[]};
const kind=(file:AssetRow)=>file.type?.split('/')[0] || (/\.(mp4|webm|mov)$/i.test(file.path)?'video':/\.(png|jpe?g|webp)$/i.test(file.path)?'image':/\.(mp3|wav|m4a|ogg)$/i.test(file.path)?'audio':'file');
const size=(bytes:number)=>bytes>1048576?(bytes/1048576).toFixed(1)+' MB':Math.ceil(bytes/1024)+' KB';
export function AssetGallery({project,files,revision,location='cloud'}:{project:string;files:AssetRow[];revision?:number;location?:'cloud'|'local'}){
 const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[preview,setPreview]=useState<{file:AssetRow;url:string;kind:string}|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const generation=useRef(0),objectURL=useRef('');
 useEffect(()=>{setPreview(null);setBusy(false);return ()=>{generation.current++;if(objectURL.current)URL.revokeObjectURL(objectURL.current);};},[project,revision]);
 async function show(file:AssetRow){const request=++generation.current;setBusy(true);setError('');try{
 if((document.getElementById('projectSelect') as HTMLSelectElement)?.value!==project)throw new Error('Refresh after switching projects.');
 const api=(globalThis as any).Companion;
 const blob=location==='local'?await api.get('projects/'+project+'/'+file.path):await(await api.request('/v1/storage/cloud-file',{method:'POST',project,headers:{'Content-Type':'application/json'},body:JSON.stringify({project,path:file.path,revision})})).blob();
 if(request!==generation.current)return;
 if(objectURL.current)URL.revokeObjectURL(objectURL.current);
 const url=URL.createObjectURL(blob.slice(0,blob.size,file.type||({image:'image/webp',video:'video/mp4',audio:'audio/wav'} as Record<string,string>)[kind(file)]));objectURL.current=url;setPreview({file,url,kind:kind(file)});
 }catch(e){if(request===generation.current)setError((e as Error).message);}finally{if(request===generation.current)setBusy(false);}}
 const media=files.filter(file=>['image','video','audio'].includes(kind(file))&&!file.type?.includes('svg'));
 const visible=media.filter(file=>(filter==='all'||kind(file)===filter)&&file.path.toLowerCase().includes(query.toLowerCase()));
 return <section aria-label="Media gallery" className="space-y-4"><div className="section-heading"><div><h3>Media library</h3><p>{media.length} saved images, clips and audio files. Previews load when selected.</p></div></div>
 <div className="grid2"><div className="field"><label>Find media<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Scene, chunk or filename"/></label></div><div className="field"><label>Media type<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All media</option><option value="image">Images</option><option value="video">Video clips</option><option value="audio">Audio</option></select></label></div></div>
 {error&&<p role="alert" className="error-banner">{error}</p>}
 {preview&&<div className="media-preview"><div className="row justify-between"><span className="min-w-0 break-all text-xs">{preview.file.path}</span><a href={preview.url} download={preview.file.path.split('/').pop()}>Download</a></div>{preview.kind==='image'?<img src={preview.url} alt={preview.file.path}/>:preview.kind==='video'?<video key={preview.url} src={preview.url} controls playsInline preload="metadata"/>:<audio key={preview.url} src={preview.url} controls preload="metadata"/>}</div>}
 <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{visible.map(file=><div key={file.path} className="asset-tile"><span className="eyebrow">{kind(file)==='video'?'Video clip':kind(file)} · {size(file.bytes)}</span><p className="my-2 break-all text-sm font-medium">{file.path.split('/').pop()}</p><p className="hint">{file.tasks?.map(task=>task.id).join(', ')||'Project asset'} · {file.sync||'Cloud saved'}</p><Action disabled={busy} onClick={()=>show(file)} aria-label={'Preview '+file.path.split('/').pop()}>{busy?'Loading…':'Preview '+kind(file)}</Action></div>)}</div>
 {!visible.length&&<p className="empty-state">No matching media in this saved project.</p>}
 </section>;
}
