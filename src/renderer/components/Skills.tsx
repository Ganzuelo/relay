import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AppState, Bot, CatalogEntry, CatalogSkillDetail, SkillDetail, SkillInfo } from '../../shared/types';
import { MAX_AGENT_SKILLS } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { parseFrontmatterBody } from '../lib/skillText';
import { Markdown } from '../lib/markdown';
import { Modal, Shell } from './Modal';
import { Toggle } from './controls';

const originLabel = (s: SkillInfo) =>
  s.origin === 'agent' ? `by ${s.author ?? 'agent'}` : s.source?.label ?? (s.origin === 'folder' ? 'Local folder' : s.origin);

/** Runs an async action, keeping a busy flag and the last error message. */
function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); setError('');
    try { await fn(); } catch (e) { setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); } finally { setBusy(null); }
  };
  return { busy, error, run };
}

// ---------------------------------------------------------------- agent tab

export function SkillsTab({ state, bot, onBrowse, onView }: { state: AppState; bot: Bot; onBrowse(): void; onView(id: string): void }) {
  const { busy, error, run } = useAction();
  const enabled = (bot.skills ?? []).map(id => state.skills.find(s => s.id === id)).filter((s): s is SkillInfo => !!s);
  const drafts = state.skills.filter(s => s.status === 'draft' && s.ownerAgentId === bot.id);
  const suggestions = bot.skillSuggestions ?? [];
  const scouting = bot.skillScout?.state === 'running';
  const hasRole = bot.label.trim() !== '';

  return (
    <div className="skills-tab">
      <div className="skills-tab__bar">
        <span className="text-secondary">{enabled.length} of {MAX_AGENT_SKILLS} skills</span>
        <span className="skills-tab__actions">
          <button className="pill-button pill-button--small" disabled={!hasRole || scouting} title={hasRole ? `Find skills for ${bot.label}` : 'Give this agent a label (its role) first'}
            onClick={() => run('scout', () => api().scoutSkills(bot.id))}>
            {scouting ? <><span className="spinner" /> Finding…</> : <><Icon name="sparkles" size={14} /> Find skills</>}
          </button>
          <button className="pill-button pill-button--small" onClick={onBrowse}><Icon name="plus" size={14} /> Add</button>
        </span>
      </div>
      {(error || bot.skillScout?.state === 'error') && <p className="skills-tab__error">{error || bot.skillScout?.detail}</p>}

      {suggestions.length > 0 && (
        <section className="settings-section">
          <h3 className="settings-section__title">Suggested for {bot.label || bot.name}</h3>
          <div className="settings-card">
            {suggestions.map(s => (
              <div key={s.key} className="skill-row skill-row--suggestion">
                <div className="skill-row__text">
                  <span className="skill-row__name">{s.name}{s.kind === 'create' && <span className="chip chip--inline">New</span>}</span>
                  <span className="skill-row__desc">{s.reason || s.description}</span>
                </div>
                <div className="skill-row__actions">
                  <button className="icon-button icon-button--ghost icon-button--sm" aria-label={`Dismiss ${s.name}`} title="Dismiss" onClick={() => run(s.key, () => api().dismissSkillSuggestion(bot.id, s.key))}><Icon name="close" size={12} /></button>
                  <button className="pill-button pill-button--small" disabled={busy === s.key} title={s.kind === 'create' ? `${bot.name} will write this skill as a draft for you to review` : undefined}
                    onClick={() => run(s.key, () => api().acceptSkillSuggestion(bot.id, s.key))}>
                    {busy === s.key ? '…' : s.kind === 'create' ? 'Write it' : 'Add'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {drafts.length > 0 && (
        <section className="settings-section">
          <h3 className="settings-section__title">Waiting for your review</h3>
          <div className="settings-card">
            {drafts.map(d => (
              <button key={d.id} className="skill-row skill-row--button" onClick={() => onView(d.id)}>
                <div className="skill-row__text">
                  <span className="skill-row__name">{d.name}<span className="chip chip--inline">{d.updatesSkillId ? 'Update' : 'Draft'}</span></span>
                  <span className="skill-row__desc">{d.description}</span>
                </div>
                <Icon name="chevron-right" size={12} />
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="settings-section">
        <h3 className="settings-section__title">Skills</h3>
        {enabled.length ? (
          <div className="settings-card">
            {enabled.map(s => (
              <div key={s.id} className="skill-row">
                <button className="skill-row__text skill-row__text--button" onClick={() => onView(s.id)}>
                  <span className="skill-row__name">{s.name}</span>
                  <span className="skill-row__desc">{s.description}</span>
                  <span className="skill-row__origin">{originLabel(s)}</span>
                </button>
                <Toggle ariaLabel={`${s.name} enabled`} checked onChange={() => run(s.id, () => api().setAgentSkill(bot.id, s.id, false))} />
              </div>
            ))}
          </div>
        ) : (
          <p className="details__empty skills-tab__empty">
            Skills are repeatable ways of working so your agent completes tasks consistently.
            {hasRole ? ' Press Find skills to have it pick skills for its role.' : ' Give this agent a label like “Product Designer” and it will suggest skills for the role.'}
          </p>
        )}
      </section>
      {(bot.runtime === 'xai' || bot.runtime === 'muse' || ((bot.runtime === 'openai' || bot.runtime === 'anthropic') && state.providers[bot.runtime].authMode === 'apiKey')) && (
        <p className="settings-section__note">Agents using an API key can't use skills yet. Skills work with Claude Code, Codex, and Claude or ChatGPT account sign-in.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- viewer

export function SkillViewer({ state, skillId, botId, onClose }: { state: AppState; skillId: string; botId?: string; onClose(): void }) {
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const { busy, error, run } = useAction();
  const info = state.skills.find(s => s.id === skillId);
  const bot = botId ? state.bots.find(b => b.id === botId) : undefined;

  useEffect(() => { api().readSkill(skillId).then(setDetail).catch(() => setDetail(null)); }, [skillId, info?.version]);
  if (!info) return null;
  const body = detail ? parseFrontmatterBody(detail.content) : '';
  const enabledHere = !!bot?.skills?.includes(info.id);
  const target = info.updatesSkillId ? state.skills.find(s => s.id === info.updatesSkillId) : undefined;

  return (
    <Modal className="skill-viewer" onClose={onClose} ariaLabel={`Skill ${info.name}`}>
      <div className="skill-viewer__head">
        <div>
          <div className="skill-viewer__name">{info.name}{info.status === 'draft' && <span className="chip chip--inline">{info.updatesSkillId ? 'Proposed update' : 'Draft'}</span>}</div>
          <div className="text-secondary skill-viewer__meta">
            {originLabel(info)}
            {info.source?.repo && <> · {info.source.repo}{info.source.commit && <> @ {info.source.commit.slice(0, 7)}</>}</>}
            {info.license && <> · {info.license}</>}
            {info.version > 1 && <> · v{info.version}</>}
          </div>
        </div>
        <button className="icon-button icon-button--ghost" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </div>
      <p className="skill-viewer__desc">{info.description}</p>
      {target && <p className="settings-section__note">Proposed by {info.author} as an update to “{target.name}”. Approving replaces that skill's instructions.</p>}
      {info.hasScripts && <p className="skill-viewer__warn">This skill includes scripts. Agents run them only through their normal sandbox and approval prompts.</p>}
      <div className="skill-viewer__body bubble--bot">{detail ? <Markdown text={body} /> : <span className="text-tertiary">Loading…</span>}</div>
      {detail && detail.files.length > 1 && (
        <details className="skill-viewer__files"><summary>{detail.files.length} files</summary><ul>{detail.files.map(f => <li key={f}>{f}</li>)}</ul></details>
      )}
      {error && <p className="skills-tab__error">{error}</p>}
      <div className="skill-viewer__actions">
        {info.status === 'draft' ? (
          <>
            <button className="pill-button" disabled={!!busy} onClick={() => run('discard', async () => { await api().discardSkillDraft(info.id); onClose(); })}>Discard</button>
            <button className="pill-button pill-button--primary" disabled={!!busy} onClick={() => run('approve', async () => { await api().approveSkillDraft(info.id); onClose(); })}>Approve</button>
          </>
        ) : confirmUninstall ? (
          <>
            <span className="text-secondary">Remove {info.name} from Relay and every agent?</span>
            <button className="pill-button" onClick={() => setConfirmUninstall(false)}>Cancel</button>
            <button className="pill-button pill-button--danger" onClick={() => run('uninstall', async () => { await api().uninstallSkill(info.id); onClose(); })}>Uninstall</button>
          </>
        ) : (
          <>
            <button className="text-button text-button--danger" onClick={() => setConfirmUninstall(true)}>Uninstall</button>
            <span className="flex-spacer" />
            {bot && (
              <button className={'pill-button' + (enabledHere ? '' : ' pill-button--primary')} disabled={!!busy}
                onClick={() => run('toggle', () => api().setAgentSkill(bot.id, info.id, !enabledHere))}>
                {enabledHere ? `Remove from ${bot.name}` : `Add to ${bot.name}`}
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- browser

type BrowserTab = 'catalog' | 'installed' | 'sources';

export function SkillBrowser({ state, botId, onClose, onView, embedded }: { state: AppState; botId?: string; onClose(): void; onView(id: string): void; embedded?: boolean }) {
  const [tab, setTab] = useState<BrowserTab>('catalog');
  const [catalog, setCatalog] = useState<CatalogEntry[] | null>(null);
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const bot = botId ? state.bots.find(b => b.id === botId) : undefined;
  const enabled = new Set(bot?.skills ?? []);

  const load = (refresh: boolean) => run('catalog', async () => setCatalog(await api().getSkillCatalog(refresh)));
  useEffect(() => { load(false); }, []);
  // Re-derive "installed" from the live library so buttons update as the user installs.
  const entries = useMemo(() => (catalog ?? []).map(c => {
    const src = state.skillSources.find(x => x.id === c.sourceId);
    const folder = c.key.slice(c.key.indexOf('/') + 1);
    const installed = src && state.skills.find(s => s.source?.repo === src.repo && s.source?.path === `${src.path}/${folder}`);
    return { ...c, installedId: installed?.id };
  }), [catalog, state.skills, state.skillSources]);
  const q = query.trim().toLowerCase();
  const match = (t: string) => !q || t.toLowerCase().includes(q);

  const installButton = (c: CatalogEntry) => {
    const installed = c.installedId;
    if (bot && installed && enabled.has(installed)) return <span className="text-success app-card__state">Added</span>;
    if (bot) return <button className="pill-button pill-button--small" disabled={busy === c.key} onClick={() => run(c.key, () => installed ? api().setAgentSkill(bot.id, installed, true) : api().installSkill(c.key, bot.id))}>{busy === c.key ? '…' : 'Add'}</button>;
    if (installed) return <span className="text-success app-card__state">Installed</span>;
    return <button className="pill-button pill-button--small" disabled={busy === c.key} onClick={() => run(c.key, () => api().installSkill(c.key))}>{busy === c.key ? '…' : 'Install'}</button>;
  };

  return (
    <Shell embedded={embedded} className="connect skill-browser" onClose={onClose} ariaLabel="Skills">
      {/* Inside Settings, the page header and close button come from Settings. */}
      {!embedded && <>
        <button className="connect__close icon-button icon-button--ghost" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        <div className="connect__header">
          <h2 className="connect__title">{bot ? `Add skills to ${bot.name}` : 'Skills'}</h2>
          <span className="connect__count">{state.skills.filter(s => s.status === 'active').length} installed{bot && ` · ${enabled.size} of ${MAX_AGENT_SKILLS} on ${bot.name}`}</span>
        </div>
      </>}
      <div className="connect__search-row skill-browser__toolbar">
        <label className="search-field">
          <Icon name="search" size={14} />
          <input placeholder="Search skills" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <div className="tabs tabs--inline" role="tablist">
          {(['catalog', 'installed', 'sources'] as BrowserTab[]).map(t => (
            <button key={t} role="tab" aria-selected={tab === t} className={'tab' + (tab === t ? ' is-selected' : '')} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
          ))}
        </div>
      </div>
      {error && <p className="skills-tab__error skill-browser__error">{error}</p>}
      <div className="connect__scroll">
        {tab === 'catalog' && (
          !catalog ? <p className="details__empty">{busy === 'catalog' ? 'Fetching skill catalogs…' : 'Couldn’t load the catalog.'}</p> : (
            state.skillSources.map(src => {
              const items = entries.filter(c => c.sourceId === src.id && (match(c.name) || match(c.description)));
              if (!items.length) return null;
              return (
                <section key={src.id} className="connect__section">
                  <h3 className="connect__section-title">{src.label} <span className="text-tertiary skill-browser__src">{src.repo}{src.commit && ` @ ${src.commit.slice(0, 7)}`}{src.trusted ? ' · trusted' : ''}</span></h3>
                  <div className="connect__grid">
                    {items.map(c => (
                      <div key={c.key} className="app-card">
                        <button className="app-card__main" aria-label={`Preview ${c.name}`}
                          onClick={() => c.installedId ? onView(c.installedId) : setPreview(c.key)}>
                          <span className="skill-glyph"><Icon name="cube" size={18} /></span>
                          <span className="app-card__text">
                            <span className="app-card__name">{c.name}</span>
                            <span className="app-card__desc" title={c.description}>{c.description}</span>
                          </span>
                        </button>
                        {installButton(c)}
                      </div>
                    ))}
                  </div>
                </section>
              );
            })
          )
        )}
        {tab === 'catalog' && catalog && (
          <div className="skill-browser__foot"><button className="text-button" disabled={busy === 'catalog'} onClick={() => load(true)}><Icon name="refresh-cw" size={14} /> {busy === 'catalog' ? 'Refreshing…' : 'Check sources for updates'}</button></div>
        )}

        {tab === 'installed' && (
          <section className="connect__section">
            {state.skills.filter(s => match(s.name) || match(s.description)).length === 0 && <p className="details__empty">No skills installed yet. Install some from the catalog.</p>}
            <div className="settings-card">
              {state.skills.filter(s => match(s.name) || match(s.description)).map(s => (
                <div key={s.id} className="skill-row">
                  <button className="skill-row__text skill-row__text--button" onClick={() => onView(s.id)}>
                    <span className="skill-row__name">{s.name}{s.status === 'draft' && <span className="chip chip--inline">Draft</span>}</span>
                    <span className="skill-row__desc">{s.description}</span>
                    <span className="skill-row__origin">{originLabel(s)} · used by {state.bots.filter(b => b.skills?.includes(s.id)).length} agent(s)</span>
                  </button>
                  {bot && s.status === 'active' && (
                    <Toggle ariaLabel={`${s.name} on ${bot.name}`} checked={enabled.has(s.id)} onChange={v => run(s.id, () => api().setAgentSkill(bot.id, s.id, v))} />
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === 'sources' && <Sources state={state} botId={botId} />}
      </div>
      {preview && (() => {
        const entry = entries.find(c => c.key === preview);
        return entry && <CatalogPreview entry={entry} action={installButton(entry)} onClose={() => setPreview(null)} />;
      })()}
    </Shell>
  );
}

/** Read-only look at a catalog skill before installing it; the action mirrors the card's Install/Add button. */
function CatalogPreview({ entry, action, onClose }: { entry: CatalogEntry & { installedId?: string }; action: ReactNode; onClose(): void }) {
  const [detail, setDetail] = useState<CatalogSkillDetail | null>(null);
  const [failed, setFailed] = useState('');
  useEffect(() => { api().readCatalogSkill(entry.key).then(setDetail).catch(e => setFailed((e as Error).message)); }, [entry.key]);
  const hasScripts = detail?.files.some(f => /\.(sh|bash|ps1|py|js|mjs|cjs|ts|rb|pl|bat|cmd)$/i.test(f));
  return (
    <Modal className="skill-viewer" onClose={onClose} ariaLabel={`Preview ${entry.name}`}>
      <div className="skill-viewer__head">
        <div>
          <div className="skill-viewer__name">{entry.name}<span className="chip chip--inline">Preview</span></div>
          <div className="text-secondary skill-viewer__meta">
            {entry.sourceLabel}{entry.trusted && ' · trusted'}{entry.license && <> · {entry.license}</>}
          </div>
        </div>
        <button className="icon-button icon-button--ghost" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </div>
      <p className="skill-viewer__desc">{entry.description}</p>
      {hasScripts && <p className="skill-viewer__warn">This skill includes scripts. Agents run them only through their normal sandbox and approval prompts.</p>}
      <div className="skill-viewer__body bubble--bot">
        {detail ? <Markdown text={parseFrontmatterBody(detail.content)} /> : <span className={failed ? 'text-danger' : 'text-tertiary'}>{failed || 'Loading…'}</span>}
      </div>
      {detail && detail.files.length > 1 && (
        <details className="skill-viewer__files"><summary>{detail.files.length} files</summary><ul>{detail.files.map(f => <li key={f}>{f}</li>)}</ul></details>
      )}
      <div className="skill-viewer__actions"><span className="flex-spacer" />{action}</div>
    </Modal>
  );
}

function Sources({ state, botId }: { state: AppState; botId?: string }) {
  const [repo, setRepo] = useState('');
  const [sub, setSub] = useState('skills');
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  return (
    <>
      <section className="connect__section">
        <h3 className="connect__section-title">Catalog sources</h3>
        <div className="settings-card">
          {state.skillSources.map(s => (
            <div key={s.id} className="settings-row">
              <span className="settings-row__stack">
                <span>{s.label} {s.trusted && <span className="chip chip--inline">Trusted</span>}</span>
                <span className="text-secondary">{s.repo}/{s.path}{s.commit ? ` @ ${s.commit.slice(0, 7)}` : ''}{s.error ? ` · ${s.error}` : ''}</span>
              </span>
              {!s.builtIn && <button className="icon-button icon-button--ghost icon-button--sm" aria-label={`Remove ${s.label}`} title="Remove source" onClick={() => run(s.id, () => api().removeSkillSource(s.id))}><Icon name="trash" size={14} /></button>}
            </div>
          ))}
          <div className="settings-row">
            <input className="field" placeholder="GitHub owner/repo or Git URL" value={repo} onChange={e => setRepo(e.target.value)} />
            <input className="field field--compact" placeholder="skills" aria-label="Folder with skills" value={sub} onChange={e => setSub(e.target.value)} />
            <button className="pill-button pill-button--small" disabled={!repo.trim() || busy === 'add'} onClick={() => run('add', async () => { await api().addSkillSource(repo.trim(), sub.trim() || 'skills'); setRepo(''); })}>{busy === 'add' ? 'Adding…' : <><Icon name="plus" size={14} /> Add source</>}</button>
          </div>
        </div>
        <p className="settings-section__note">Added sources are not trusted: agents can suggest their skills, but they're never added automatically.</p>
      </section>
      <section className="connect__section">
        <h3 className="connect__section-title">Install from this computer</h3>
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-row__stack"><span>Import your Claude Code and Codex skills</span><span className="text-secondary">Copies skills from ~/.claude/skills, ~/.codex/skills and ~/.agents/skills into Relay. The originals aren't changed.</span></span>
            <button className="pill-button pill-button--small" disabled={busy === 'import'} onClick={() => run('import', async () => { const n = (await api().importLocalSkills()).length; setNote(n ? `Imported ${n} skill${n === 1 ? '' : 's'}.` : 'Nothing new to import.'); })}><Icon name="download" size={14} /> Import</button>
          </div>
          <div className="settings-row">
            <span className="settings-row__stack"><span>Install a skill folder</span><span className="text-secondary">Any folder containing a SKILL.md.</span></span>
            <button className="pill-button pill-button--small" disabled={busy === 'folder'} onClick={() => run('folder', () => api().installSkillFromFolder(botId))}><Icon name="folder-open" size={14} /> Choose folder…</button>
          </div>
        </div>
        {(note || error) && <p className={error ? 'skills-tab__error' : 'settings-section__note'}>{error || note}</p>}
      </section>
    </>
  );
}

// ---------------------------------------------------------------- chat card

export function SkillProposalCard({ state, message, onView }: { state: AppState; message: import('../../shared/types').Message; onView(id: string): void }) {
  const p = message.skill!;
  const bot = state.bots.find(b => b.id === message.botId);
  const { busy, run } = useAction();
  const exists = state.skills.some(s => s.id === p.skillId);
  return (
    <div className="msg msg--bot">
      <div className="question-card">
        <div className="question-card__title">
          {p.kind === 'new' ? `${bot?.name ?? 'Agent'} wants to save a new skill: ${p.name}` : `${bot?.name ?? 'Agent'} proposes an update to ${p.name}`}
        </div>
        {message.text && <div className="question-card__text">{message.text}</div>}
        {p.status === 'pending' && exists ? (
          <div className="question-card__actions">
            <button className="pill-button" onClick={() => onView(p.skillId)}>Review</button>
            <button className="pill-button" disabled={!!busy} onClick={() => run('d', () => api().discardSkillDraft(p.skillId))}>Discard</button>
            <button className="pill-button pill-button--primary" disabled={!!busy} onClick={() => run('a', () => api().approveSkillDraft(p.skillId))}>Approve</button>
          </div>
        ) : <span className="status-chip"><span className="status-chip__dot" />{p.status === 'approved' ? 'Approved' : p.status === 'discarded' ? 'Discarded' : 'No longer available'}</span>}
      </div>
    </div>
  );
}
