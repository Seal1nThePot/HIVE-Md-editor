import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from '../../shared/icons';
import './ribbon-display.css';

export default function WorkspaceViewBar({ children }: { children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return <section className="office-ribbon workspace-view-bar" aria-label="工作区工具">
    <div className="workspace-view-heading">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        工作区视图 <ChevronDown size={13}/>
      </button>
    </div>
    <div id={id} className="ribbon-body view-ribbon" hidden={!open}>{children}</div>
  </section>;
}
