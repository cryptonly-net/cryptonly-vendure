import { raw } from 'body-parser';
import type { IncomingMessage, ServerResponse } from 'http';

import type { RequestWithRawBody } from './types';

/**
 * Keeps the exact request bytes on `req.rawBody`. Webhook signatures are computed over the raw
 * body, so it must not be parsed and re-serialised before verification.
 */
export const rawBodyMiddleware = raw({
    type: '*/*',
    limit: '1mb',
    verify(req: IncomingMessage, _res: ServerResponse, buf: Buffer) {
        (req as RequestWithRawBody).rawBody = Buffer.from(buf);
    },
});
