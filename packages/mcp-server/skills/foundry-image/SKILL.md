---
name: foundry-image
description: "Generate art with the foundry bridge's generate_image tool and put it on a Foundry document (actor portrait or token, item image, scene background, new scene, journal page), or upload an existing image with upload_asset and set it on a document. Use when asked to make a portrait, token, battlemap, handout or item picture for Foundry, or to put an image into the running world."
---

# Images into Foundry

## Generate and apply in one call

`generate_image { prompt, kind, apply? }` runs the Codex CLI on the bridge's machine,
uploads the result and can apply it. Those writes are verified and undoable.

- `kind`: `portrait`, `token`, `battlemap`, `handout` or `item` (sets style and size).
- `apply.to`: `actor`, `actorToken`, `item`, `sceneBackground` (with `levelId` for a
  Foundry 14 level), `newScene` (sized to the image) or `journal` (a hidden page).
- If it is not done within `waitSeconds` it returns `{ jobId, status: "running" }`.
  Poll with `check_image_job`, which also uploads and applies once finished. Stop
  with `cancel_image_job`. Jobs live in memory and are lost if the bridge restarts.
- An error naming Codex means the bridge's machine needs `codex login`, or `CODEX_BIN`
  set to the absolute path of `codex`. Say so; do not invent another backend.

Write a vivid prompt about the subject: look, mood, light, framing. Tell the user the
image is AI-generated if that matters for their world.

## An image that already exists

1. `upload_asset { source, target, filename, contentBase64, mimeType }`. `source` is
   `data` locally or `forgevtt` on The Forge; ask if unsure. Use a lowercase filename
   without spaces. Pass base64 from a file, never paste image data into the
   conversation. The result carries the stored **path**.
2. Set the path on the document:

   | Target | documentType | Field |
   | --- | --- | --- |
   | Actor portrait | `Actor` | `img` |
   | Actor default token | `Actor` | `prototypeToken.texture.src` |
   | Scene background | `Scene` | `background` on `create_scene`, or `background.src` |
   | Item icon | `Item` | `img` |
   | Journal image | `JournalEntry` page | page `src` |

   Use `update_document { documentType, id, data: { <field>: "<path>" } }`, or
   `create_scene` with `background` for a new scene, and read the result's `ok`.

A token already placed on a scene keeps its own `texture.src`; changing the actor
does not change it. Update that token too, or remove and place it again.

## Token rings

Do not set `ring.*` fields by hand for generated art: tokens set up that way did not
render the ring shader in testing. Use the vtta-tokenizer module instead (actor sheet,
header menu, **Tokenizer**, **Apply**); it bakes the frame into a new image and sets
`prototypeToken.texture.src`. Check `game.modules.get("vtta-tokenizer")?.active` first.

## Guardrails

- These writes hit the live world. Confirm before replacing an image the user cares
  about, and never delete without explicit confirmation.
- For a batch, show the plan (subjects, target documents) and get a go-ahead first.
- Report the document, the field and the stored path, and offer another attempt with
  a changed prompt.
