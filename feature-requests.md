# Feature requests

Things to build later. Nothing here is started.

## Make it mobile friendly

The home page already folds down to a phone, but the player does not: the swara view, the transport
rows and the ornament lens are laid out for a wide screen and a mouse. Needs a phone layout and
touch gestures (drag to scrub, pinch to zoom, long-press to select a passage).

## Sing along with a live trajectory

Sing along and see how your own trajectory maps onto the song's, drawn live as you sing, with the
song either playing or muted.

Compute heavy: do this later. The player has a basic microphone trace today; this request is for a
proper live overlay that stays locked to the song's line and shows where the two part ways.

## A guide that sings the swaras

Play the guide with the swaras actually sung ("Sa", "Re", "Ga" …) instead of a monotonic beep.
One idea: sample my own voice singing each swara and play those back at the right pitch and length.

## An MCP server for direct audio interaction

An MCP (Model Context Protocol) server, so an AI assistant can work with the audio directly rather
than through the page. For example: add a song to the queue, read back its Sa, scale and swaras,
find a passage's ornaments, and play or loop a passage at a chosen speed.

## Done

- **The swara wheel** (asked for as "a better way to show swaras: the polygon"): the player now
  shows the swara being sung on a twelve-point wheel with the scale drawn as a shape inside it.
