# Chat attachments

Drop files anywhere in an open conversation to attach them to its draft. The overlay appears only for file drags. You can also use **+ → Attach files** or paste an image into the prompt. Remove individual cards before sending; images have thumbnails. Messages can contain only attachments, and busy agents queue them with the message.

Attachment drafts belong to the current agent and task and survive switching chats or reloading Relay. Relay copies file bytes into its local profile (`relay/attachments`) when they are added, so subsequent edits, deletion, or movement of the original file do not change a queued or sent attachment. Metadata stays with queued and sent messages. File copies are retained locally, including files removed from drafts; automatic cleanup is not implemented yet.

Supported formats: PNG, JPEG, WebP, GIF, PDF, and UTF-8 text/code files listed in `src/shared/attachments.ts`. Folders, Office documents, archives, and other binary formats are not supported. Limits: 10 files per message, 20 MB per file, 50 MB total, and 48 KB combined text-file contents. API conversations also enforce their existing context budget, including attachment estimates, and may require smaller files.

Text content is included directly in model input. Images use native multimodal input. OpenAI Responses and Claude providers receive PDF content directly; Codex receives the saved PDF path with a request to read it using its file tools, subject to its normal permissions. OpenAI-compatible Chat Completions providers support images and text but reject PDFs. The selected model must support the attached media type; vendor-specific restrictions still apply.

Queued edits preserve attachments. Retry resends the same files. API history includes attachments while their turns fit within the history budget. Restoring a missing vendor session uses Relay's existing text checkpoint and excerpts; old binary attachments are not replayed automatically.

Verification:

- `npm run test:attachments`: file validation and persistence, queue delivery, and real API serialization against local HTTP fixtures.
- `npm run test:attachments-ui`: hidden Electron window with an isolated profile, file drag/drop, picker, paste, previews, removal, draft persistence, attachment-only send, transcript cards, and provider payloads.
- `node scripts/test-session-adapters.mjs`: actual Codex and Claude adapters with mocked vendor transports, including attachment delivery.
