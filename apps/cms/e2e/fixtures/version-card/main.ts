import { defineTemplate } from '@signforge/template-sdk';

defineTemplate({
  prepare(ctx) {
    document.getElementById('headline')!.textContent = String(ctx.data.headline);
    document.getElementById('note')!.textContent = String(ctx.data.note);
  },
});
