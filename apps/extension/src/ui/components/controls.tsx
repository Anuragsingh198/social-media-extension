import type {ComponentProps,ReactNode} from 'react';

export function Card({id,title,caption,children}: {id?:string;title:string;caption?:string;children:ReactNode}) {
  return <section id={id} className="card scroll-mt-20">
    <div className="mb-4"><h2 className="text-sm font-semibold tracking-tight text-slate-100">{title}</h2>
      {caption && <p className="mt-1 text-xs leading-relaxed text-slate-400">{caption}</p>}</div>{children}
  </section>;
}
export function Disclosure({id,title,children,open=false}: {id?:string;title:string;children:ReactNode;open?:boolean}) {
  return <details id={id} open={open || undefined} className="disclosure"><summary>{title}</summary>
    <div className="space-y-3 pt-4">{children}</div></details>;
}
export function Hint({id,children}: {id?:string;children?:ReactNode}) {
  return <p id={id} className="hint" role={id?.endsWith('Status')?'status':undefined}>{children}</p>;
}
type InputProps=ComponentProps<'input'> & {label:string;id:string};
export function Field({label,id,...props}: InputProps) {
  return <div className="field"><label htmlFor={id}>{label}</label><input id={id} {...props}/></div>;
}
export function TextArea({label,id,...props}: ComponentProps<'textarea'> & {label:string;id:string}) {
  return <div className="field"><label htmlFor={id}>{label}</label><textarea id={id} {...props}/></div>;
}
export function Select({label,id,...props}: ComponentProps<'select'> & {label:string;id:string}) {
  return <div className="field"><label htmlFor={id}>{label}</label><select id={id} {...props}/></div>;
}
export function Action({children,...props}: ComponentProps<'button'>) {
  return <button type="button" {...props}>{children}</button>;
}
export function Check({id,children,defaultChecked}: {id:string;children:ReactNode;defaultChecked?:boolean}) {
  return <label className="check"><input id={id} type="checkbox" defaultChecked={defaultChecked}/><span>{children}</span></label>;
}
export function Password({id,label,labelId,autoComplete,placeholder}: {id:string;label:string;labelId?:string;autoComplete:string;placeholder?:string}) {
  return <div className="field"><label id={labelId} htmlFor={id}>{label}</label><div className="password-field">
    <input id={id} type="password" autoComplete={autoComplete} placeholder={placeholder}/>
    <Action className="toggle-password" data-for={id} aria-label={`Show ${label.toLowerCase()}`} aria-pressed="false" title="Show password">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path className="eye-slash" d="m3 3 18 18"/></svg>
    </Action>
  </div></div>;
}
