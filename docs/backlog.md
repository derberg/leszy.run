# Backlog

Ideas and work items to revisit later. They are not planned or scheduled, only parked here so we don't forget them.

## Emoji pool (`backend/src/lib/emoji.js`)

Current pool: 127 unique animals, creatures and fantasy beings (Unicode only). `random_avatar_emoji()` in `supabase/migrations/20261028120000_profiles_avatar_emoji.sql` draws account avatars (and, through `registration_participant_emoji()`, the emoji of runners from online registration) from a copy of this pool. `backend/test/avatarEmojiPool.test.js` keeps the two equal. A migration that already ran is never edited, so a change to the pool needs a new migration that replaces `random_avatar_emoji()`, and the test must read that new file.

### Candidates to consider adding

Extra Unicode (text, no implementation needed), low effort:
- 🫍 orca (new variant, separate from 🐳)
- 🦪 oyster
- 🐀 rat
- 👹 ogre, 👺 goblin, 🧌 troll: "beast mode" / trail horror vibe
- 👾 alien monster, 🤖 robot: arcade/bionic vibe
- 💀 skull, ☠️ skull-and-crossbones: hardcore/ultra vibe
- 🎅 Santa, 🤶 Mrs. Santa: seasonal, only for winter events

Custom images (requires implementation), high effort:
- Custom `leszy.run` themed creatures, AI-generated (DALL·E / Midjourney / SD) from one prompt template, or commissioned from an illustrator
  - Trail-specific mythology: leszy, rusałka, mokradła creatures, forest spirits
  - Pack of ~20-30 unique Polish folklore creatures
- OpenMoji extras (8 useful): doe, narwhal, beluga, porpoise, spouting-orca, goldfish, pigeon, macaw
- BlobCats pack (~60 cat variants, Apache/OFL license, commercial-safe)

### Implementation notes for custom image support

Requires:
1. Storage: Supabase Storage bucket OR static files in `public/public/emojis/`
2. Schema: either extend `participants.emoji` to accept a URL/slug, or add an `emoji_custom_url` column
3. Render component: `<EmojiBadge value={...} />` in `@leszyrun/ui` that detects Unicode vs custom and renders `<span>` or `<img>` accordingly. It replaces the direct render sites: `Podium` and `TeamResults` in `@leszyrun/ui`, `ParticipantsTable.jsx` and `RaceControl.jsx` in `frontend/`, and `Checkin.jsx` in `public/`.
4. Pool integration: `POOL` in `emoji.js` includes custom slugs like `:leszy:`; `pickEmoji()` works unchanged
5. Admin UI: upload page for custom emoji (drag & drop, name, enable/disable in pool)
6. Constraints: max 256x256, <100KB, prefer WebP over GIF, hash filename for cache busting
7. UI concern: animated GIFs in results tables may distract; consider a static thumbnail in tables and the animation on the profile

### Community emoji databases surveyed (April 2026)

Not viable for commercial fantasy-creature expansion:
- OpenMoji (CC-BY-SA 4.0): only 11 extra animals beyond Unicode
- Mutant Standard (CC-BY-NC-SA 4.0): rich fantasy creatures, but the non-commercial license blocks leszy.run
- 7TV / BTTV / FFZ: 1M+ emotes, mostly copyright-violating user uploads
- Mastodon emojos.in: licenses unclear
- BlobCats: only cat variants, ~60 sprites (permissive license, could work)
- Twemoji / Emojitwo / Noto / Fluent / Blobmoji: Unicode-only, same set, different art styles

Conclusion: for a richer creature pool, AI generation or an illustrator commission is the only path.
