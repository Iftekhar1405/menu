round({
  id: "lpp-r1",
  title: "Round 1 — Landing page polish: what polish means, and how far it goes",
  settled: "Nothing settled yet. Known from the code: the page already runs Lenis smooth scroll and GSAP ScrollTrigger (hero intro, velocity-boosted marquees, settling slips, scroll-swapped step scenes, lamp flicker, turning table card, cinema dim, cursor torch on the details grid). Interactive today: a drag/arrow carousel, hero cursor parallax (desktop only), FAQ accordions, the tour video.",
  qs: [
    {
      id: "q1",
      t: "What does polish mean here — add interaction, or fix what is already there first?",
      ctx: "The page is not a blank slate. It already carries a lot of motion. Adding more on top of a base that stutters makes the page feel worse, not better.",
      o: [
        "Add interaction everywhere — the page should respond to the visitor at every scroll depth",
        "Craft pass only — refine easing, timing, spacing and type; add no new interactions",
        "Audit first: find what feels slow, janky or dead, fix that, then add the new interaction",
        "Add one or two signature moments people remember, and leave the rest alone"
      ],
      r: 2,
      why: "This serves the highly-interactive goal rather than fighting it. Three marquees, a scrub timeline and a pointermove handler already compete for the same frame budget. An audit round is cheap and tells us where new interaction will actually land."
    },
    {
      id: "q2",
      t: "How much of the page is in scope?",
      ctx: "Nine sections: hero, receipt ribbon, problem, how-it-works, features (design carousel, orders board, ticket rail, details grid), printed cards, tour, FAQ, final call, footer.",
      o: [
        "Every section, top to bottom",
        "Hero and final call only — the two that decide whether someone signs up",
        "The product sections (how-it-works, features, printed cards) — where the story is told",
        "Whichever sections the audit says are weakest"
      ],
      r: 0,
      why: "You asked to polish the page, not a part of it. Scoping to the whole page keeps the rhythm consistent; a half-polished page reads as inconsistent rather than focused."
    },
    {
      id: "q3",
      t: "What kind of interaction do you mean by highly interactive?",
      ctx: "The page is already heavily scroll-driven. More scroll effects would add noise to a channel that is already full. These are different channels.",
      o: [
        "Pointer-reactive: hover states, cursor-following light, tilt, magnetic buttons",
        "More scroll-driven: extra pinned scenes, scrubbed sequences, longer choreography",
        "Things the visitor can actually play with: drag a kitchen ticket, tap a table, build an order and watch the board react",
        "A real, working slice of the product embedded in the page"
      ],
      r: 2,
      why: "For a POS product, letting someone move a ticket and see the board respond demonstrates the product and is memorable. Scroll choreography is already saturated, and pointer tricks alone read as decoration."
    },
    {
      id: "q4",
      t: "Does highly interactive apply on phones too?",
      ctx: "Hero cursor parallax is already disabled on coarse pointers. Hover, cursor-follow and tilt have no honest touch equivalent, and phones have the smallest frame budget.",
      o: [
        "Yes — every interaction needs a touch equivalent, full parity",
        "Desktop gets the full show; phone gets a simpler, faster version of the same page",
        "Phone first — assume most visitors arrive on a phone and design for that"
      ],
      r: 1,
      why: "Pointer-driven interaction cannot be faked on touch, and forcing parity usually drags the desktop version down to the weaker common denominator. A lean phone version is the honest trade."
    },
    {
      id: "q5",
      t: "How strict is same aesthetic?",
      ctx: "You said polishing, not redesign. But real polish often needs small corrections to spacing, type scale and alignment — the kind of change that is invisible alone and obvious in aggregate.",
      o: [
        "Locked. No change to colour, type, layout or the night-restaurant metaphor. Motion and interaction only",
        "Metaphor and palette locked; spacing, type scale, radii and component detail may be refined",
        "Open to small aesthetic upgrades where they raise quality — a new accent, a texture, a new section layout"
      ],
      r: 1,
      why: "Option 0 blocks most of what polish actually is. Option 2 drifts toward the redesign you ruled out. Locking the identity while freeing the micro-detail is the polish lane."
    },
    {
      id: "q6",
      t: "What may I add to the toolchain?",
      ctx: "Installed today: gsap 3.15, lenis 1.3, Next 15, React 19. No framer-motion, no canvas or WebGL library. Every GSAP plugin (Draggable, Flip, SplitText, MorphSVG, Observer) is free to use with the version you already have.",
      o: [
        "Nothing new. GSAP core, ScrollTrigger, Lenis and CSS only",
        "GSAP plugins already covered by the installed package — Draggable, Flip, SplitText, Observer — but no new dependency",
        "Any dependency, including canvas or WebGL for a hero"
      ],
      r: 1,
      why: "Draggable and Flip are exactly what the drag-a-ticket interaction needs, and they cost no new package and no licence. WebGL would blow the budget and break the hand-made paper feel the page is built on."
    },
    {
      id: "q7",
      t: "What are the guardrails — how do we know polish has not made the page worse?",
      ctx: "Reduced motion is fully handled today: the whole timeline is skipped and the CSS shows a finished still page. More interaction puts that, and load performance, at risk.",
      o: [
        "Keep the current reduced-motion policy and judge performance by eye each round",
        "Prioritise the experience; accept a cost on slow devices",
        "Record the current Lighthouse and LCP numbers now as a baseline, agree a budget, and hold every round to it. Reduced motion stays fully supported"
      ],
      r: 2,
      why: "By eye is how pages quietly get slower. A measured baseline taken before any change is cheap, and it turns is this still fast into a yes or no rather than an argument."
    },
    {
      id: "q8",
      t: "How do we agree when a section is done?",
      ctx: "Interaction quality is the hardest thing to specify in words. Feels cheap and feels expensive differ by about 80ms of easing.",
      o: [
        "You look at it in the browser each round and we iterate until you are happy",
        "You give me two or three reference sites whose interaction feel you want, and I match that bar",
        "We write a checklist of polish criteria up front and tick it off per section"
      ],
      r: 1,
      why: "References collapse a long argument about feel into something checkable. Since the look is staying put, the references are only for interaction quality, not for style."
    }
  ]
});
