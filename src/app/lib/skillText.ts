/** Returns the Markdown body of a SKILL.md, without its YAML frontmatter. */
export function parseFrontmatterBody(text: string): string {
  const m = text.replace(/^\uFEFF/, '').match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/);
  return (m ? m[1] : text).trim();
}
