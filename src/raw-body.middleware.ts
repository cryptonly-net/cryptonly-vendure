import { raw } from 'body-parser';
import type { IncomingMessage, ServerResponse } from 'http';

import type { RequestWithRawBody } from './types';

/**
 * Keeps the exact request bytes on `req.rawBody`. Webhook signatures are computed over the raw
 * body, so it must not be parsed and re-serialised before verification.
 *
 * `_body` tells the body-parser 1.x parsers that older Vendure versions register later that the
 * stream has already been read.
 */
export const rawBodyMiddleware = raw({
    type: '*/*',
    limit: '1mb',
    verify(req: IncomingMessage, _res: ServerResponse, buf: Buffer) {
        (req as RequestWithRawBody).rawBody = Buffer.from(buf);
        (req as RequestWithRawBody & { _body?: boolean })._body = true;
    },
});
