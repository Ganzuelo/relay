// Reads what people paste as a skill source. Besides owner/repo and Git URLs, it accepts a GitHub folder link
// (https://github.com/owner/repo/tree/<branch>/<folder>) and splits it into the repository and the folder.
// Sources sync the repository's default branch, so the branch in a folder link is not kept.

export interface SkillSourceInput { repo: string; path?: string }

export function parseSkillSource(input: string): SkillSourceInput {
  const text = input.trim();
  const folder = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/(?:tree|blob)\/[^/]+(?:\/(.*?))?\/?$/i.exec(text);
  if (folder) {
    // A source is the folder that holds skill folders, so a link to one skill's SKILL.md points two levels up;
    // a link to any other file points at its folder.
    const sub = (folder[3] ?? '').replace(/(?:^|\/)[^/]+\/SKILL\.md$/i, '').replace(/\/[^/]+\.[\w]+$/, '');
    return { repo: `${folder[1]}/${folder[2]}`, path: sub || undefined };
  }
  return { repo: text.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '').replace(/\.git$/, '').replace(/\/$/, '') };
}
