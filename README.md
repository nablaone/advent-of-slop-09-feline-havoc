# Feline havoc

Day 9 of [Advent of AI Slop](https://advent-of-slop.quesma.com): feline havoc.

**Live:** https://nablaone.github.io/advent-of-slop-09-feline-havoc/

You are the cat. The humans are out, and the Christmas living room is yours. Run through it in 3D with the camera
behind you. Everything has physics: chairs tip over, books spill off the shelf, the tree falls and its ornaments
shatter, and the TV comes off its stand. Each thing you knock over or break adds to your havoc score. Do it fast to
build a combo.

The cat always recovers. A long drop starts the righting reflex: it flips, twists back and lands on its feet. If
something heavy hits it, it tumbles. If it is still spinning when it lands, it flops on its side, then gets up and
walks it off.

- **Keyboard and mouse**: W to run, A and D or the mouse to turn, S to back up, Shift to sprint, Space to jump,
  click or F to swat with a paw, wheel to zoom, M to meow, R to reset the room. The camera always stays behind the
  cat.
- **Touch**: left thumb to run and turn, right thumb to turn, buttons to jump, swat and meow.

## Sources

- No external data, pictures or sounds. The room, the cat and every object are built from simple shapes in code.
  Textures are drawn on a canvas, and every sound is made with the
  [Web Audio API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API).
- Libraries: [three.js](https://threejs.org/) for 3D and [cannon-es](https://github.com/pmndrs/cannon-es) for
  physics.

## How it was made

Built with Claude Code (agent) running Claude Opus 5.5 (model), in one session, from the brief "first person view,
from behind, run the cat through everything, it should recover from falling". It was tested in Chrome by scripted
runs: landing on each surface, knock-downs, the tree falling and the frame rate. Tokens used: not measured.

```sh
pnpm install
pnpm dev      # http://localhost:5173/
pnpm build
```
