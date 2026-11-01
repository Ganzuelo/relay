import type { ReactNode } from 'react';
import '../styles/project-overview.css';

/** Keep overview headings aligned whether or not a section has actions. `menu` is the module's ⋯ button, always last. */
export function ProjectSectionHeader({ title, meta, actions, menu, headingId }: { title: string; meta?: ReactNode; actions?: ReactNode; menu?: ReactNode; headingId?: string }) {
  return <div className="project-page__section-head">
    <div className="project-section-heading"><h2 id={headingId} tabIndex={headingId ? -1 : undefined} className="settings-section__title">{title}</h2>{meta}</div>
    {(actions || menu) && <div className="project-section-actions">{actions}{menu}</div>}
  </div>;
}
