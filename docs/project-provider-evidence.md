# Project provider evidence

Checked by Michael on 2026-10-25 using public official documentation. No account credentials were used. This verifies documented contracts, not a live authenticated integration.

## Vercel

- https://vercel.com/docs/rest-api/deployments/list-deployments documents `GET https://api.vercel.com/v7/deployments`, Bearer authorization, and `projectId`, `teamId`, `target`, `branch`, `sha`, and pagination/filter parameters. The older /v6 path in the initial adapter is not the version shown in current documentation.
- https://vercel.com/docs/rest-api/projects/retrieve-a-list-of-projects documents authenticated project discovery with optional team filtering. Use the exact documented response shape and pagination; avoid assuming unlimited results.
- Account/project discovery and deployment status are separate from site uptime. Never describe a ready deployment as an uptime check.
- A personal token connection must be described as token authorization, not OAuth. Confirm available token scoping in the provider's current token-creation UI; do not promise narrowly scoped read-only tokens unless supported. Relay should only issue GET requests.

## GitHub Pages

- https://docs.github.com/en/rest/pages/pages documents `GET /repos/{owner}/{repo}/pages`. Fine-grained tokens require repository access and `Pages: read`. The docs also say the endpoint can be used unauthenticated for public resources.
- The documented site response includes `status`, `html_url`, and `source` metadata. Publishing can use `legacy` or `workflow` build types. A site response does not establish detailed Actions deployment history or site availability.
- https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user documents repository discovery. Do not assume all discovered repositories have Pages enabled; handle site-not-enabled and permission failures explicitly.
- Current documentation examples use an explicit GitHub API version header. Pin a supported version deliberately and document it.

## Cursor Codebase

Josh supplied `https://cursor.com/codebase/zpln/PLTE/tree/main`. Fetching that page returned HTTP 403. Support the supplied browser URL pattern and display `zpln/PLTE`, but do not infer a clone endpoint, credentials flow, public availability, or status API from that URL. This is link-format support, not verified hosted-Git integration.

## Verification and recovery

Authenticated live-account checks remain pending until an authorized account is available. All automated provider checks must use injected responses and disposable credentials. Removing a connection must remove Relay's stored token without altering the provider's site/project. No production publishing or shared Relay restart was performed for this research.

## Renderer icon review

The initial GitLab, Bitbucket, Azure and Cursor paths were unverified approximations. The renderer now uses Relay’s existing neutral Git branch icon for these providers and GitHub, with provider names in repository previews and accessible link labels. Vercel uses a geometric triangle. No third-party logo asset or unverified attribution is claimed; verified brand assets can replace the fallback in a separate review.
