import { defineTemplate } from '@signforge/template-sdk';

defineTemplate({
  prepare(ctx) {
    document.getElementById('headline')!.textContent = String(ctx.data.headline);
    document.getElementById('badge')!.textContent = String(ctx.data.badge);
  },
});
