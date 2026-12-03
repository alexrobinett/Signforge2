import { defineTemplate } from '@signforge/template-sdk';
import { readableOn } from '@signforge/template-sdk/contrast';

interface Item {
  name: string;
  description: string;
  price: string;
  tag: string;
  soldOut: boolean;
}

defineTemplate({
  async prepare(ctx) {
    const stage = document.getElementById('stage')!;
    const accent = String(ctx.data.accent);
    document.documentElement.style.setProperty('--accent', accent);
    if (ctx.data.theme === 'light') stage.classList.add('light');
    // A spot that hides sold-out items draws the rest; one that marks them keeps each in its place, its price a mark.
    const all = (ctx.data.items as Item[]) ?? [];
    const items = ctx.data.soldOut === 'hide' ? all.filter((it) => !it.soldOut) : all;
    // A short menu reads better as one centred column.
    if (items.length <= 5) stage.classList.add('one-col');
    const list = document.getElementById('items')!;
    const tpl = document.getElementById('row') as HTMLTemplateElement;
    items.forEach((it, i) => {
      const li = tpl.content.firstElementChild!.cloneNode(true) as HTMLElement;
      li.style.setProperty('--i', String(i));
      li.querySelector('.name')!.textContent = it.name;
      li.querySelector('.tag')!.textContent = it.tag;
      li.querySelector('.price')!.textContent = it.soldOut ? 'Sold out' : it.price;
      if (it.soldOut) li.classList.add('sold-out');
      li.querySelector('.desc')!.textContent = it.description;
      list.appendChild(li);
    });
    // Tags are the accent on the theme's background: amber, for one, does not read on the light one. They are large
    // text at 1080p (2.6vmin, 28 px), where 3:1 reads.
    stage.style.setProperty('--accent-text', readableOn(getComputedStyle(stage).getPropertyValue('--bg'), accent, { large: true }));
    // Measured in the board's own faces: lay out, so they load, then wait for them.
    list.getBoundingClientRect();
    const page = document.body;
    await document.fonts.ready;
    // New data while the faces loaded: the SDK put a fresh body in place and inits again.
    if (document.body !== page) throw new Error('new data replaced this prepare');
    // Any board whose rows overflow the list area, such as ten rows of long names, which ran past the screen's foot
    // (#616): the rows' type steps down, to 70% at least, then the rows that still do not fit go from the end.
    // By layout, not painted boxes, so the rows' intros do not count. A board with no rows yet has none to fit.
    const over = () => {
      const last = list.querySelector<HTMLElement>('.item:last-child');
      return last !== null && last.offsetTop + last.offsetHeight > list.offsetTop + list.clientHeight + 1;
    };
    for (let fit = 95; fit >= 70 && over(); fit -= 5) list.style.setProperty('--fit', String(fit / 100));
    while (list.children.length > 1 && over()) list.lastElementChild!.remove();
  },
});
