import type { ReactNode } from 'react';
import '../styles/project-overview.css';

/** Keep overview headings aligned whether or not a section has actions. */
export function ProjectSectionHeader({ title, meta, actions }: { title: string; meta?: ReactNode; actions?: ReactNode }) {
  return <div className="project-page__section-head">
    <div className="project-section-heading"><h2 className="settings-section__title">{title}</h2>{meta}</div>
    {actions && <div className="project-section-actions">{actions}</div>}
  </div>;
}
