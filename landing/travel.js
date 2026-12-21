// The cards go down the page with the scroll. Each one leaves an empty gap, turns over, and lands in its place.
// Two rules: a card moves only where there is no text, and it keeps its shape. Everything depends only on where the page is.
const still = matchMedia("(prefers-reduced-motion: reduce)");
const column = matchMedia("(max-width: 1080px)");
const clamp = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => x * x * (3 - 2 * x);
const mix = (a, b, t) => a + (b - a) * t;

export function travel(lookAt) {
  const cards = [...document.querySelectorAll(".flip")].map((node) => ({ node, start: document.querySelector(node.dataset.from) }));
  const fan = document.querySelectorAll(".spread .card:not(#hand-card)");
  const peek = document.querySelector(".spread .cam");
  const hanging = document.querySelector(".how > .cam");
  const ending = document.querySelector(".end .cam");
  let width = 0;
  let queued = false;

  const place = (node) => {
    const box = node.getBoundingClientRect();
    const zoom = parseFloat(getComputedStyle(node.parentElement).scale) || 1;
    return { x: box.left + box.width / 2 + scrollX, y: box.top + box.height / 2 + scrollY, w: node.offsetWidth * zoom, turn: parseFloat(getComputedStyle(node).rotate) || 0 };
  };

  function rest({ node }) {
    for (const name of ["translate", "rotate", "scale", "transform"]) node.style[name] = "";
  }

  function measure() {
    const high = document.documentElement.clientHeight;
    const last = document.documentElement.scrollHeight - high;
    cards.forEach(rest);
    cards.forEach((card, i) => {
      card.home = place(card.node);
      // In one column, the way to the second and third steps is full of text: they turn over where they are.
      card.source = column.matches && "alone" in card.node.dataset ? card.home : place(card.start);
      card.to = Math.min(last - 2, card.home.y - high * 0.52);
      card.from = Math.max(0, Math.min(card.source.y - high * 0.7, card.to - high * 0.35));
      // The three steps are dealt one after the other.
      if (!column.matches && i > 0 && i < 4) card.from += (i - 1) * high * 0.07;
    });
    width = innerWidth;
    draw();
  }

  function draw() {
    queued = false;
    const moving = !still.matches;
    document.body.classList.toggle("travels", moving);
    for (const card of cards) {
      const { node, home, source, from, to } = card;
      card.done = moving ? clamp((scrollY - from) / (to - from)) : 1;
      if (card.done === 1) {
        rest(card);
        continue;
      }
      const t = smooth(card.done);
      const lift = Math.sin(Math.PI * t);
      const [x, y] = [mix(source.x, home.x, t), mix(source.y, home.y, t)];
      node.style.translate = `${x - home.x}px ${y - home.y}px`;
      node.style.rotate = `${mix(source.turn, home.turn, t) + (source === home ? 0 : lift * 5)}deg`;
      node.style.scale = mix(source.w / home.w, 1, t);
      node.style.transform = `perspective(1600px) rotateY(${(1 - t) * 180}deg)`;
      if (card.done > 0) lookAt(x - scrollX, y - scrollY);
    }

    // The hand closes without its card, and the chameleon ducks behind it. In the last one, it comes up when the card has landed.
    const left = moving ? clamp(cards[0].done * 2.2) : 0;
    fan.forEach((side, i) => (side.style.transform = `rotate(${left * (i ? -9 : 9)}deg)`));
    peek.style.transform = `translateY(${left * 22}%)`;
    hanging.style.setProperty("--swing", `${moving ? Math.sin(scrollY / 130) * 7 : 0}deg`);
    const landed = cards.at(-1).done === 1;
    ending.dataset.mood = landed ? "happy" : "idle";
    ending.classList.toggle("ducked", !landed);
  }

  const ask = () => {
    if (!queued) requestAnimationFrame(draw);
    queued = true;
  };
  addEventListener("scroll", ask, { passive: true });
  still.addEventListener("change", measure);
  // A phone changes its height when its bar hides. That is not a new layout, and must not make the cards jump.
  addEventListener("resize", () => innerWidth !== width && measure());
  new ResizeObserver(measure).observe(document.querySelector("main"));
  document.fonts?.ready.then(measure);
  measure();
}
