# Swara Lens

**See every swara. Slow down every gamaka.**

Swara Lens takes a song, lifts the voice out of it, and draws the melody the singer sang: every
swara, slide and shake on a swara grid, with Sa, the scale and the tempo worked out for you. Then it
lets you slow a passage down, loop it, take an ornament apart into its swaras, and rebuild it one
step at a time until you can sing it.

It was built for learning the fast ornaments in Bollywood songs (gamakas, murkis, harkats) that go
by too quickly to hear.

![The player: a harkat opened in the ornament lens](docs/screenshot.jpg)

Everything runs on your own computer. Your songs are never uploaded anywhere.

![The home page: a live drawing of the demo phrase](docs/home.jpg)

## Quick start

You need macOS or Linux, Python 3.10 or newer, and about 2 GB of free disk space.

```bash
git clone https://github.com/pipiLongstocking/swara-lens.git
```

```bash
cd swara-lens
```

```bash
./run.sh
```

The first run sets itself up (it downloads about 1 GB of libraries, once) and then opens the app in
your browser at `http://localhost:8642`. A short built-in demo clip is there to try straight away.

To add a song, drop an mp3 (or wav, flac, m4a) on the page. Analysing a five-minute song takes about
70 seconds on an M2 Mac with 8 GB of memory; the first song also downloads the voice-separation model (a few
hundred MB, once). After that the song opens instantly whenever you come back.

Songs are analysed one at a time. If you add several, the ones still waiting show a **Remove**
button, which takes a song out of the queue before its turn comes.

Press `Ctrl+C` in the terminal to stop the app.

### Keep it running, at http://swaralens.xyz

```bash
./always-on.sh
```

starts the app in the background now and at every login, on port 80 so the address needs no port
number (`http://localhost` works straight away). It prints one line to add to `/etc/hosts`, which
needs your password once, so that `http://swaralens.xyz` opens it on this Mac. That name forwards
to `http://localhost`, because browsers play the app's audio and open the microphone only on a
secure page, and plain http counts as secure only for localhost. The app still answers only this
computer. `./always-on.sh remove` undoes it; the log is in
`~/Library/Logs/swara-lens.log`.

## How to learn an ornament with it

1. Open the song and press **Hardest first** in the ornament list, or just play and stop where
   something goes by too fast.
2. Click the ornament (or drag across any passage in the view). It starts looping, and the **lens**
   opens: a magnified picture with every swara it touches labelled, written out as
   `Ga ↗ Ma ↗ Pa ↗ Dha ↘ Pa …`.
3. Drop the speed to 50% or 25%. The pitch stays the same; only time stretches.
4. Click a numbered step to hear just that one move between two swaras.
5. Press **Build it up**: it plays step 1, then steps 1–2, then 1–3, and so on, repeating each and
   leaving a gap for you to sing it back. This is the break-it-down, piece-it-together loop.
6. Switch **Listen to** to **Guide** and choose **Crisp swaras**: a plain synth voice plays each swara
   of the ornament as a clean separate note, so you hear exactly which notes are in it. **Swaras vs
   singer** alternates that with the real thing.
7. Press **Speed ladder** to climb 40 → 55 → 70 → 85 → 100% once it starts to sit in your voice.
8. Turn on **Sing along** (wear headphones): your own pitch is drawn in green over the singer's line,
   and **Call & response** scores each take.

## What it does

**Analysis (once per song)**

- Separates the voice from the music, so you can hear the singer alone or turn the music down.
- Tracks the sung pitch 200 times a second, finely enough to follow a murki.
- Finds **Sa**, the tuning, and the nearest parent scale, named as a Hindustani thaat, a Carnatic
  melakarta and a Western mode.
- Finds the **tempo** and beat positions.
- Leaves out what is not sung: a breath, an "s" or "sh", and the faint tail of a note in the reverb
  all get a pitch from a pitch tracker, and none of them is drawn or named.
- Names a swara only where the voice lands or turns. Vibrato, wobble and small pulls towards a
  neighbour stay part of the swara they decorate instead of becoming notes of their own. The first
  swara of every phrase is always named, however short.
- Writes the melody out as swaras and marks the ornaments: **meend** (slide), **kan** (grace touch),
  **andolan** (slow swing), **gamak** (heavy shake), **murki** (quick cluster) and **harkat** (longer
  run), each with the swaras it passes through and a difficulty from 1 to 5.

**The player**

- A scrolling swara view: the melody line over one lane per swara, with held notes, ornaments, beats,
  phrase breaks and a map of the whole song. Scroll, drag and zoom freely. A song that fits is
  shown whole; for a wider one the lanes stay still until the voice is about to leave them, then
  glide once to where the next few seconds are.
- Every note is named on the line, and so is every quick touch between notes, with a dot at the
  turning point. Underneath, the melody is written out as sargam: notes full size, touches small
  and raised, the way kan swaras are written.
- **The swara wheel**: twelve places on a circle with Sa at the top, the song's scale drawn as a
  shape inside it and named at its corners. The corner of the swara being sung lights up, the next
  one is ringed, and a needle follows the line, so an ornament is seen swinging between
  corners. The swara's lane glows on the plot as well.
- The line is drawn **Smooth** or **As sung**, and `R` switches between them (the line eases from
  one shape to the other). Smooth locks the line to the swaras: every note sits exactly on its
  lane, every touch of an ornament reaches its swara, and in between the line glides, moving when
  the voice moves and easing out of one lane and into the next. What was really sung (every slide,
  pull and vibrato, without consonant dips) is traced faintly behind it. As sung is the pitch
  exactly as tracked.
- Slow down to 25% without changing pitch. Gapless looping of any passage, with loop edges that snap
  to note and phrase boundaries.
- Three ways to listen: the singer, the singer plus a guide voice, or the guide alone. The guide can
  follow the line, play each swara as a crisp separate note, or play only the plain tune.
- The ornament lens and its four drills: build-up, speed ladder, call and response, swaras vs singer.
- Sing along with your microphone and see your pitch against the singer's.
- A Sa–Pa drone and a metronome click that follow the song.
- Transpose the whole song to your own Sa.
- Everything it guessed can be corrected in one click: pick another Sa, halve or double the tempo
  (or ⅔ and 1½ for 6/8 songs), set the beats in a cycle, and say where beat 1 falls. Nothing needs
  re-analysing.
- Bookmarks for the passages you are working on, and copy-as-text for any ornament's notation.
- Swara names in Hindustani sargam (komal underlined, tivra ticked, octave dots), Carnatic
  (R1, G3, …) or Western note names.

## Keyboard shortcuts

| Key | Does |
| --- | --- |
| `Space` | Play / pause |
| `←` `→` | Back / forward 2 s (with `Shift`: 0.25 s) |
| `[` `]` | Set the loop start / end at the playhead |
| `L` | Loop on / off |
| `P` | Loop the phrase under the playhead |
| `Esc` | Clear the loop, close the lens |
| `-` `=` | Slower / faster by 5% |
| `1` `2` `3` `4` | Speed 25 / 50 / 75 / 100% |
| `G` | Singer → both → guide |
| `S` | Guide plays: the line → crisp swaras → plain tune |
| `R` | Line: smooth ↔ exactly as sung |
| `N` `B` | Next / previous ornament |
| `D` `C` `M` | Drone, click, sing along |
| `Z` `X` | Zoom out / in |
| `F` | Follow the playhead |

In the view: click to jump, drag to select a passage, double-click to loop a phrase or open an
ornament, scroll to move, pinch or `⌘`-scroll to zoom in time, `⌥`-scroll to zoom in pitch.

## How it works

| Step | Where | How |
| --- | --- | --- |
| Read the audio | `swaralens/audio_io.py` | libsndfile reads mp3, wav, flac and ogg directly; other formats go through a bundled ffmpeg. No system ffmpeg is needed. |
| Separate the voice | `swaralens/separate.py` | [Demucs](https://github.com/adefossez/demucs) `htdemucs_ft`, using the Mac's GPU when there is one. The music is the mix minus the voice. |
| Track the pitch | `swaralens/pitch.py` | [CREPE](https://github.com/maxrmorrison/torchcrepe) gives a robust, octave-correct track; a short-window autocorrelation (about three pitch periods) then sharpens it so fast ornaments are not smeared. Pitch that is only an instrument leaking into the vocal track is recognised and dropped, and so is pitch read off hiss: a frame with most of its power above 3.5 kHz, or a flat spectrum, is a breath or a sibilant. |
| Find Sa and the scale | `swaralens/tonic.py` | Candidates for Sa are scored on the key of the accompaniment, the notes the singer holds longest, and the notes phrases end on. |
| Find the beat | `swaralens/rhythm.py` | librosa's beat tracker on the accompaniment. |
| Notes and ornaments | `swaralens/transcribe.py` | The voice only counts as having left a swara once it is most of the way to the next one, so vibrato, wobble and small pulls stay one note; a slow swing that settles on the neighbour is two. Movement between notes is classified by its shape, speed and range. Consonants and syllable onsets are detected and not mistaken for ornaments. The faint trace is the tracked pitch with consonants bridged and jitter smoothed out; nothing melodic is removed from it. The Smooth line locks that to the swaras: it holds each named swara on its lane and, between two, follows how far the voice has got from one to the next, eased at both ends, taking at least 50 ms over any change. |
| Play it back | `web/js/engine.js` | [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/) runs as a WebAssembly audio worklet. The stretcher, the guide synth and the playhead all read one shared time map, which keeps them locked together at any speed. |

Each analysed song is a folder in `library/` holding the two stems as FLAC and one `analysis.json`.
When the note model improves, older songs are brought up to date from the pitch already stored in
them the next time the app starts: it takes a second and nothing is re-analysed.
The player is plain JavaScript modules and Canvas: there is no build step.

## How far to trust it

What has been measured:

- **Pitch tracking**, on a synthetic voice with a known contour: typical error under 5 cents on held
  notes and under 12 cents inside fast ornaments (`tests/test_pitch.py`).
- **Playback**: the pitch coming out of the speakers matches the drawn line at the playhead to
  within about 1 cent at 100%, 50% and 25% speed, and loops repeat without a gap.
- **A real song** (Arijit Singh's *Phir Le Aya Dil*): Sa comes out as G, the same key a published
  chord chart gives. The faint trace stays within 0.02 of a semitone of the tracked pitch half
  the time and within 0.13 nine times in ten; the rest is consonants it draws straight across.
  On the Smooth line, all 686 notes sit on their swara through their middle third, all 44 touches
  reach theirs, and 81% of the sung time is drawn exactly on a lane.

What to keep in mind:

- **Breaths are told from singing by their sound, not by ear.** A breath or sibilant is recognised
  as hiss. A very breathy sung note could be taken for one and left out; switch to **As sung** if
  a note you can hear is missing from the line.
- **Ornament detection is a best guess.** It finds the real ones, and it also flags some ordinary
  movement between syllables, mostly as short kans and murkis. Sorting by *Hardest first* puts the
  substantial ones at the top. The pitch line is the ground truth: trust it over the labels.
- **Which swara a movement gets is a judgement.** The voice counts as having reached a neighbour
  once it is about 0.7 of a semitone away; a pull that stops short of that is drawn but not named.
  A touch that lasts under about 40 ms on a consonant is treated as the consonant.
- **Consonants are drawn straight across**, since they are not pitch. Where the voice settles on a
  swara right after a consonant it is kept. Switch to **As sung** to see what was removed.
- **The scale is the nearest parent scale, not a raga.** Film songs borrow notes freely; the scale
  panel shows which swaras are used and how much.
- **Tempo can come out as a multiple** of the beat you feel (half, double, or 3:2 in songs with a
  triplet feel). The Tempo panel fixes it in one click.
- **Sa can be wrong** when a song changes key or sits ambiguously between relative scales. The Sa
  panel lists the next best guesses and has a drone to check by ear.
- Passages much quieter than the main vocal while the music is louder are treated as instrument
  leakage and left blank. Very soft singing over a loud arrangement can be lost this way.
- Developed and tested on macOS (Apple Silicon) in a Chromium browser. It should work elsewhere, but
  that has not been tested.

## What is planned

See [`feature-requests.md`](feature-requests.md): a phone layout, a live sing-along trajectory,
and a guide voice that sings the swara names.

## Command line

```bash
.venv/bin/python -m swaralens analyze "path/to/song.mp3" --title "Song · Singer"
```

analyses a song without the browser. `python -m swaralens serve --port 9000 --no-open` starts the
server on another port, and `python -m swaralens demo` regenerates the demo clip.

## Tests

```bash
.venv/bin/python -m pytest
```

The tests synthesise voices with known answers (a glide, an andolan, a murki of 60 ms notes, a held
note that wobbles, a 60 ms touch, a known Sa and tempo) and check that the analyser recovers them.

## Project layout

```
run.sh            set up and start
swaralens/        the analyser and the local server (Python)
web/              the player (HTML, CSS, JavaScript modules, no build step)
  js/             engine (playback), view (canvas), lens (drills), home and motion (home page), model, swara names
  vendor/         Signalsmith Stretch
  fonts/          self-hosted open-licence fonts
demo/             a short synthetic clip (original, generated by swaralens/synth.py)
tests/            pytest suite
library/          your analysed songs (never committed)
DESIGN.md         the visual brief the interface follows
feature-requests.md   what is planned next
```

## Your songs stay yours

The app listens only on `127.0.0.1` and makes no network requests after set-up. Songs, stems and
analyses live in `library/`, which git ignores, so nothing you analyse can end up in a commit. Only
analyse music you have the right to use.

## Design

The interface follows [`DESIGN.md`](DESIGN.md): a warm cream page, serif headings, a single coral
accent, and the instrument itself on a dark surface. That brief is the "Claude" DESIGN.md from
[VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md); only its look is
borrowed. This project is not affiliated with Anthropic and uses none of its names or marks.

## Credits and licences

Swara Lens is released under the [MIT licence](LICENSE). It stands on:

- [Demucs](https://github.com/adefossez/demucs) (MIT) for voice separation
- [torchcrepe](https://github.com/maxrmorrison/torchcrepe) (MIT) for pitch tracking
- [librosa](https://librosa.org) (ISC) for beat tracking and tuning
- [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) (MIT) for
  slowing audio down, vendored in `web/vendor/`
- Cormorant Garamond, Inter and JetBrains Mono (SIL Open Font License), see `web/fonts/LICENSES.md`
- The Claude DESIGN.md from [awesome-design-md](https://github.com/VoltAgent/awesome-design-md) (MIT)
