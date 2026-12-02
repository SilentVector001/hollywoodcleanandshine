# Genesis Room: an AI that learns to live

A closed room, one humanoid AI agent, and a glowing ball of food.

The agent starts life lying on the floor with no idea how to move. Through
practice it learns to **crawl**, then **stand**, then **walk**, and then to
**forage**: find the food, touch it, and watch it move somewhere new, again and
again, for life. It keeps practising **in the cloud while the app is closed**,
so each time you open it you can see how far it has grown.

This is phase 1 of a larger idea: the room is meant to grow, eventually into an
artificial city (see [VISION.md](VISION.md)).

---

## Open it

| Where | How |
|---|---|
| **On the web** (once this folder is on the `main` branch) | `https://silentvector001.github.io/hollywoodcleanandshine/ai-sim/` |
| **On your computer** | Serve the folder, e.g. `python3 -m http.server --directory ai-sim 8000`, then open `http://localhost:8000`. Opening `index.html` directly also works, but practice runs slower that way, because browsers don't allow background threads for local files. |

### Controls

- **⏸ Pause / ▶ Continue** freezes or resumes the room (and any practice in this browser).
- **⏹ End** stops everything and saves. Come back any time, even after closing the page, and press Continue.
- **↺ Restart** starts a brand-new newborn in this browser. The cloud agent is not affected.
- **1× 2× 4×** sets the viewing speed.
- **Practise in this browser** lends your device's processor to the learning while the page is open.
- **Tap the name** to rename the agent.
- **Export / Import brain** downloads the whole agent (brain, history, journal) as one file, or loads one.

Everything auto-saves in the browser.

---

## The world

- **The room** is a 2 : 4 rectangle seen from the side: 8 m wide and 4 m tall,
  with a floor, walls and a ceiling. Real physics runs inside it (gravity,
  friction, momentum) using the [planck.js](https://piqnt.com/planck.js/) engine,
  a JavaScript port of Box2D.
- **The body** is a humanoid about 1.8 m tall and 72 kg: head, neck, a
  three-part spine (chest, abdomen, pelvis), two arms (upper arm, forearm and
  hand) and two legs (thigh, shin, foot). Its **14 joints** each have a motor,
  so they work like muscles. The glowing dots along its back are its backbone.
  The joint lights shift from blue to amber as a muscle strains.
- **The food** is a glowing orb. It counts as eaten when the agent touches it
  with a **hand or its head**. Then it reappears somewhere else, and the agent
  has to find it again, turning around if it's behind.

## How it thinks

The brain is a small neural network, a web of artificial neurons:

```
46 senses  ──►  24 neurons  ──►  24 neurons  ──►  15 commands
(body, balance,   (thinking)       (thinking)       (14 muscle targets
 touch, food,                                        + "turn around")
 inner rhythm)
```

- **Senses**: where each joint is and how fast it's moving, which way the body
  leans, whether the hands or feet touch the floor, where the food is (ahead or
  behind, near or far, high or low), and an **inner rhythm** (a steady pulse,
  like a heartbeat or a dancer counting beats). Rhythm makes repeating movements
  such as crawling and walking much easier to discover.
- **Commands**: for each joint, the brain picks a *target angle* and the motor
  pulls toward it, the way you decide where your hand goes and your muscles work
  out the force. One extra command means "turn around". It only works when the
  upper body is roughly upright, since you can't pivot on the spot while lying
  flat.

## How it learns (Evolution Strategies)

Think of a child learning to ride a bike. Each wobble is a tiny experiment: lean
a little more this way, push a little harder, and whatever kept the bike up a bit
longer gets repeated.

Every **practice round** the agent:

1. imagines **48 slightly different versions of itself**: a bit more knee here,
   a bit less arm there. They come in mirrored pairs (+change / −change), which
   makes the comparison fair;
2. tries each version twice: once with the food ahead, once with it behind;
3. lets the results **vote**. Versions that did better pull the brain toward
   their change, and worse ones push it away;
4. takes **one small step** in the direction of the vote.

Thousands of rounds later, wriggles have become crawling, crawling has become
standing, and standing has become walking. Each round also includes a short
**exam** with the agent's real, unvaried brain. Those exam results are what you
see in the charts and the journal.

## How it grows (the curriculum)

The room itself does the teaching, by changing where the food appears:

| Stage | The food… | So the agent learns to… | Graduates when… |
|---|---|---|---|
| 1 · Crawl | sits on the floor, out of arm's reach | wriggle, roll, scoot, crawl | it reaches the food in most attempts |
| 2 · Stand | floats at head height, close by. Some attempts start on its feet ("supported standing"), the rest on the floor | balance, then get up off the floor by itself | it stands half the time **with no help**, eats while standing, and has got up by itself |
| 3 · Walk | appears 2–4.5 m away, chest high | walk upright and get back up after falls | about one standing meal per attempt, **with no help** |
| 4 · Forage | keeps moving anywhere in the room | search, turn, travel, repeat | (lifelong) |

**The helping hand.** No body this tall balances by holding still; balance
means constant tiny corrections, and those are hard to discover from scratch.
So, the way a parent holds a toddler's hands, the Stand stage begins with a
gentle support: a soft lift and steadying pull at the chest, drawn as a dashed
tether from the ceiling. It **fades automatically** while the agent stands at
least 40% of the time, pauses when it struggles, and returns a little if it
really can't cope. Graduating to the next stage requires standing with **no
help at all**. It returns briefly, and weaker, for the first steps of walking.

**Growth:**

- Every meal adds **experience**, and experience raises the agent's **level**.
- Every stage it masters, its **brain grows**: 8 new neurons per thinking layer.
  New neurons start out silent (connected in, but not yet connected out), so
  nothing learned so far is lost. Practice gradually wires them in, the way new
  skills build on old ones.
- The **journal** records milestones such as the first meal, first time standing,
  stage graduations, brain growth, levels and lifetime meal counts.

### What to expect (from test runs on a 4-core machine)

| Milestone | Practice rounds | Roughly |
|---|---|---|
| First meal | 1–5 | seconds |
| Crawls to food reliably → graduates | 40–80 | 1–2 minutes |
| Stands with the helping hand, reaching up for food | 80–200 | a few minutes |
| Helping hand fades to zero; standing alone | thousands | hours of cloud practice |
| Walking, then foraging | not yet observed in testing | probably days. If it plateaus, the stage settings are the knobs to adjust |

One cloud session is about 2,000 rounds, and there are eight a day.

---

## Learning while the app is closed (the cloud)

The workflow [`.github/workflows/ai-sim-train.yml`](../.github/workflows/ai-sim-train.yml)
runs the same simulation on GitHub's computers **every 3 hours, for 40 minutes**
(about 2,000 practice rounds each time). It loads the brain, practises, and saves
the brain to a branch called **`ai-sim-state`** (one file, `agent.json`,
overwritten each time so the repository doesn't grow). When you open the app, it
fetches that file and greets you with what happened while you were away.

**To switch it on:** merge this work into the `main` branch. GitHub only runs
scheduled workflows from the default branch. To start right away instead of
waiting for the schedule, go to **Actions → "AI Sim – cloud practice" → Run
workflow**.

| You want to… | Do this |
|---|---|
| Practise now / for longer | Actions → Run workflow, set *minutes* (up to 340) |
| Restart the cloud agent from birth | Actions → Run workflow, tick *reset* (and pick a *name*) |
| Stop cloud practice | Actions → the workflow → "…" → *Disable workflow* |
| Change how often it practises | edit the `cron` line in the workflow file |

Good to know:

- This repository is **public**, so GitHub Actions minutes are free, and the
  brain file is publicly readable too.
- GitHub pauses scheduled workflows in public repositories after **60 days with
  no repository activity**. If that happens, re-enable the workflow on the
  Actions page.
- Practice in a browser and practice in the cloud are two copies of the same
  agent. The app always shows whichever copy is further along. Practice done
  only in a browser stays in that browser unless you export it.

---

## Files

```
ai-sim/
  index.html, style.css, app.js   the app: room view, controls, charts, journal
  config.js                       where the cloud brain lives
  practice-worker.js              background thread for in-browser practice
  core/                           the simulation, shared by browser and cloud
    rng.js          seeded randomness (same seed → same life)
    brain.js        the neural network, and how it grows
    body.js         the humanoid skeleton, joints and muscles
    habitat.js      the room, the food, the senses, one tick of life
    curriculum.js   stages, rewards, graduation, growth, journal
    trainer.js      Evolution Strategies (practice + vote + step)
    state.js        saving and loading the whole agent
  trainer/
    train.js        cloud/command-line practice (uses all CPU cores)
    selftest.js     quick health check: node ai-sim/trainer/selftest.js
  vendor/planck.min.js            physics engine (MIT licence)
```

Practise from the command line (on any machine with Node.js 18 or newer):

```bash
node ai-sim/trainer/train.js --state my-agent.json --minutes 30
```

Then use **Import brain** in the app to load `my-agent.json`.

### Tuning knobs

- Room size: `AISim.ROOM` in `core/curriculum.js`
- Stages (food placement, rewards, graduation rules): `STAGES` in `core/curriculum.js`
- Muscle strength and joint ranges: `JOINTS` in `core/body.js`
- Learning speed: `ES_DEFAULTS` in `core/state.js`

Changing the senses or the body changes the brain's shape, so start a new
agent after doing that.
