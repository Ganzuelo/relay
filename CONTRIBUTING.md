# Contributing to Relay

Relay is a local desktop workspace for AI conversations and agents. Bug reports,
documentation improvements, and focused pull requests are welcome.

Read the README for requirements, setup, and available tests. Explain the problem
and expected behavior in an issue or pull request. Discuss substantial changes
before beginning a large implementation.

Before submitting code, run `npm run typecheck`, `npm run build`, and the tests
relevant to your change. Use offline fixtures for automated tests; live provider
tests require explicit authorization and must never silently switch billing paths.

Keep credentials, private conversations, local profiles, research captures, and
personal account data out of contributions. Redact secrets from diagnostic output.
Preserve existing user data when changing storage or authentication.

By submitting a contribution, you agree to license your original contribution
under Relay's MIT License. Identify any third-party material you include and
preserve its applicable license and attribution notices.
