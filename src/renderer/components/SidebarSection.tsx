import { useId, useState, type ReactNode } from 'react';
import { Icon } from '../lib/ui';

/** Sidebar groups remember their visibility independently on this computer. */
export function SidebarSection({ name, storageKey, action, children }: {
  name: string;
  storageKey: string;
  action: ReactNode;
  children: ReactNode;
}) {
  const contentId = useId();
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(storageKey) === 'true'; } catch { return false; }
  });
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    try { localStorage.setItem(storageKey, String(next)); } catch { /* Visibility still works when storage is unavailable. */ }
  };

  return (
    <section className={'sidebar__section' + (collapsed ? ' is-collapsed' : '')} aria-label={name}>
      <div className="sidebar__section-header">
        <h2 className="sidebar__section-title">
          <button type="button" className="sidebar__section-toggle" aria-expanded={!collapsed} aria-controls={contentId}
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${name.toLowerCase()}`} onClick={toggle}>
            <Icon name="chevron-down" size={12} />
            {name}
          </button>
        </h2>
        {action}
      </div>
      <div id={contentId} className="sidebar__section-content" inert={collapsed}>
        <div className="sidebar__section-clip">
          <div className="sidebar__section-body">{children}</div>
        </div>
      </div>
    </section>
  );
}
