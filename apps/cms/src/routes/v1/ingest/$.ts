/**
 * `/v1/ingest/*` belongs to the API Worker, like `/v1/device/*` (see ../device/$.ts): a system's push into a data
 * source (#86). A deployed environment may route it there first; otherwise the CMS hands it over the service binding
 * unchanged, so the address the Integrations page shows works on this origin.
 */
import { createFileRoute } from '@tanstack/react-router';
import { forwardToApi } from '~/server/api.server';

const forward = ({ request }: { request: Request }) => forwardToApi(request);

export const Route = createFileRoute('/v1/ingest/$')({
  server: {
    handlers: { POST: forward },
  },
});
