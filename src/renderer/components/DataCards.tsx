// Native Intelligent UI cards: show_table (a sortable, copyable table) and show_form (several answers sent as one reply).
// Plain data rendered by React, so unlike render_ui views they need no sandbox.
import { useMemo, useState, type FormEvent } from 'react';
import type { Bot, FormField, Message } from '../../shared/types';
import { api, Icon } from '../lib/ui';

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** A cell's numeric value: numbers, or strings like "$1,234.50", "-12%" or "3.5 kg"; undefined for other text. */
function numeric(v: string | number): number | undefined {
  if (typeof v === 'number') return v;
  const m = /^\s*([-+]?)[$€£¥]?\s*([\d,]*\.?\d+)\s*(%|[a-zA-Z]{1,3})?\s*$/.exec(v);
  return m ? Number(m[1] + m[2].replace(/,/g, '')) : undefined;
}

const tsv = (rows: (string | number)[][]) => rows.map(r => r.map(c => String(c).replace(/[\t\n\r]+/g, ' ')).join('\t')).join('\n');

export function TableCardView({ message }: { message: Message }) {
  const t = message.table!;
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const [copied, setCopied] = useState(false);
  // A column is numeric when every non-empty cell is: it right-aligns and sorts by value.
  const numericCols = useMemo(() => t.columns.map((_, c) => {
    const cells = t.rows.map(r => r[c]).filter(v => v !== '');
    return cells.length > 0 && cells.every(v => numeric(v) !== undefined);
  }), [t]);
  const rows = useMemo(() => {
    if (!sort) return t.rows;
    const { col, dir } = sort;
    return [...t.rows].sort((a, b) => {
      if (a[col] === '' || b[col] === '') return a[col] === '' ? 1 : b[col] === '' ? -1 : 0; // blanks last either way
      return dir * (numericCols[col] ? numeric(a[col])! - numeric(b[col])! : String(a[col]).localeCompare(String(b[col]), undefined, { numeric: true }));
    });
  }, [t, sort, numericCols]);
  const cycle = (col: number) => setSort(s => (s?.col !== col ? { col, dir: 1 } : s.dir === 1 ? { col, dir: -1 } : null));
  const copy = () => {
    navigator.clipboard.writeText(tsv([t.columns, ...rows]));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="msg msg--bot msg--wide">
      <section className="data-card" aria-label={t.title}>
        <div className="ui-view__head">
          <Icon name="layout-dashboard" size={12} />
          <span className="ui-view__title">{t.title}</span>
          <span className="ui-view__actions">
            <button type="button" className="text-button" onClick={copy} title="Copy as tab-separated text, which pastes into spreadsheets">
              <Icon name={copied ? 'check' : 'copy'} size={12} /> {copied ? 'Copied' : 'Copy'}
            </button>
          </span>
        </div>
        <div className="data-table__scroll" role="region" aria-label={`${t.title} table`} tabIndex={0}>
          <table className="data-table">
            <thead>
              <tr>
                {t.columns.map((c, i) => (
                  <th key={i} scope="col" className={numericCols[i] ? 'is-num' : undefined}
                    aria-sort={sort?.col === i ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                    <button type="button" onClick={() => cycle(i)} title="Sort">
                      {c}<span className="data-table__sort" aria-hidden="true">{sort?.col === i ? (sort.dir === 1 ? '↑' : '↓') : ''}</span>
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>{r.map((v, ci) => <td key={ci} className={numericCols[ci] ? 'is-num' : undefined}>{typeof v === 'number' ? v.toLocaleString() : v}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="data-card__foot">
          <span>{t.rows.length} {t.rows.length === 1 ? 'row' : 'rows'}</span>
          {t.source && <span className="data-card__source">Source: {t.source}</span>}
        </div>
      </section>
    </div>
  );
}

type Values = Record<string, string | boolean>;
const initial = (f: FormField): string | boolean => (f.type === 'checkbox' ? f.default === true : f.default === undefined ? '' : String(f.default));

/** The answers as the user's reply: one line per field, readable by the user and the agent alike. */
function answerText(title: string, fields: FormField[], values: Values) {
  const line = (f: FormField) => {
    const v = values[f.id];
    const shown = f.type === 'checkbox' ? (v ? 'Yes' : 'No') : String(v).trim() || '(left blank)';
    return `- ${f.label}: ${shown.includes('\n') ? '\n  ' + shown.replace(/\n/g, '\n  ') : shown}`;
  };
  return [`${title}:`, ...fields.map(line)].join('\n');
}

/** Submitting sends every answer as one reply. Once the user has replied (submitted or typed), the card locks. */
export function FormCardView({ message, bot, messages }: { message: Message; bot: Bot; messages: Message[] }) {
  const form = message.form!;
  const [values, setValues] = useState<Values>(() => Object.fromEntries(form.fields.map(f => [f.id, initial(f)])));
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const answered = messages.slice(messages.indexOf(message) + 1).some(m => m.role === 'user' && !m.fromAgent);
  const busy = bot.status === 'working' || bot.status === 'waiting';
  const locked = answered || sending;
  const set = (id: string, v: string | boolean) => setValues(s => ({ ...s, [id]: v }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // Native validation (required, min/max, number format) runs before this; this only sends.
    setSending(true); setError('');
    try { await api().sendPrompt(bot.id, answerText(form.title, form.fields, values)); }
    catch (err) { setError(cleanError(err)); setSending(false); }
  };
  return (
    <div className="msg msg--bot">
      <form className="question-card form-card" onSubmit={submit} aria-label={form.title}>
        <div className="question-card__title">{form.title}</div>
        {form.intro && <div className="question-card__text">{form.intro}</div>}
        <fieldset disabled={locked} className="form-card__fields">
          {form.fields.map(f => {
            const id = `${message.id}-${f.id}`;
            const v = values[f.id];
            if (f.type === 'checkbox') return (
              <label key={f.id} className="form-card__check">
                <input type="checkbox" checked={v === true} onChange={e => set(f.id, e.target.checked)} />
                <span>{f.label}</span>
                {f.help && <small>{f.help}</small>}
              </label>
            );
            const common = { id, required: f.required, value: String(v), 'aria-describedby': f.help ? id + '-help' : undefined };
            return (
              <div key={f.id} className="role-field">
                <label htmlFor={id}>{f.label}{f.required && <span className="form-card__req" aria-hidden="true"> *</span>}</label>
                {f.type === 'textarea' ? <textarea {...common} placeholder={f.placeholder} className="field field--area" onChange={e => set(f.id, e.target.value)} />
                  : f.type === 'select' ? (
                    <select {...common} className="field" onChange={e => set(f.id, e.target.value)}>
                      <option value="" disabled={f.required}>{f.placeholder || 'Choose…'}</option>
                      {f.options!.map(o => <option key={o} value={o}>{o}</option>)}
                    </select>
                  ) : <input {...common} placeholder={f.placeholder} className="field" type={f.type} min={f.min} max={f.max} step={f.type === 'number' ? 'any' : undefined} onChange={e => set(f.id, e.target.value)} />}
                {f.help && <small id={id + '-help'} className="text-tertiary">{f.help}</small>}
              </div>
            );
          })}
        </fieldset>
        <div className="ask-card__foot">
          <span className="text-tertiary">{answered ? 'Answered.' : 'Or type your own reply.'}</span>
          {!answered && <button type="submit" className="pill-button pill-button--small pill-button--primary" disabled={locked || busy}>{form.submitLabel || 'Send'}</button>}
        </div>
        {error && <span className="text-danger">{error}</span>}
      </form>
    </div>
  );
}
