// The reading area starts below the sticky bars. Compare visible pixels so a short
// chapter filling its own box does not outweigh a longer chapter filling the screen.
const bar = document.querySelector('.bar');
const contents = document.querySelector('.contents');
const mark = contents.querySelector('.section-mark');
const chapters = Array.from(contents.querySelectorAll('a'), link => ({
  link,
  section: document.getElementById(link.hash.slice(1)),
}));
const horizontal = matchMedia('(max-width:999px)');
let current;
let frame;
let resized = true;

function markChapter() {
  frame = 0;
  const top = horizontal.matches ? Math.max(bar.getBoundingClientRect().bottom, contents.getBoundingClientRect().bottom)
    : bar.getBoundingClientRect().bottom;
  const bottom = document.documentElement.clientHeight;
  let largest = 0;
  let next;
  for (const {link, section} of chapters) {
    const rect = section.getBoundingClientRect();
    const visible = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
    if (visible > largest) {
      largest = visible;
      next = link;
    }
  }

  const changed = current !== next;
  if (!changed && !resized) return;
  mark.toggleAttribute('data-travel', Boolean(current && next && changed && !resized));
  resized = false;
  if (changed) {
    current?.removeAttribute('aria-current');
    next?.setAttribute('aria-current', 'location');
    current = next;
  }
  mark.hidden = !next;
  if (!next) return;
  mark.style.width = next.offsetWidth + 'px';
  mark.style.height = next.offsetHeight + 'px';
  mark.style.transform = 'translate(' + next.offsetLeft + 'px, ' + next.offsetTop + 'px)';

  // Reveal the entry inside the list without scrolling the document or moving focus.
  if (horizontal.matches) {
    const left = next.offsetLeft;
    if (left < contents.scrollLeft || left + next.offsetWidth > contents.scrollLeft + contents.clientWidth) {
      contents.scrollLeft = left - (contents.clientWidth - next.offsetWidth) / 2;
    }
  } else {
    const delta = next.getBoundingClientRect().top - contents.getBoundingClientRect().top;
    if (delta < 0) contents.scrollTop += delta;
    else if (delta + next.offsetHeight > contents.clientHeight) contents.scrollTop += delta + next.offsetHeight - contents.clientHeight;
  }
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(markChapter);
}

const sizes = new ResizeObserver(() => {
  resized = true;
  schedule();
});
sizes.observe(contents);
sizes.observe(bar);
for (const {section} of chapters) sizes.observe(section);
window.addEventListener('resize', schedule);
window.addEventListener('scroll', schedule, {passive:true});
window.addEventListener('pageshow', schedule);
markChapter();
