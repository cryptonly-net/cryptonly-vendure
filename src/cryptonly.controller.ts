import { Controller, Headers, Param, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';

import { WEBHOOK_ROUTE, WEBHOOK_SIGNATURE_HEADER } from './constants';
import { CryptonlyService } from './cryptonly.service';
import type { RequestWithRawBody } from './types';

/**
 * Receives Cryptonly invoice webhooks at
 * `POST /payments/cryptonly/:channelToken/:paymentMethodId`.
 *
 * Responds with 2xx once a delivery is handled or safely ignored, and with 5xx when it should be
 * delivered again.
 */
@Controller(WEBHOOK_ROUTE)
export class CryptonlyController {
    constructor(private readonly cryptonlyService: CryptonlyService) {}

    @Post(':channelToken/:paymentMethodId')
    async webhook(
        @Param('channelToken') channelToken: string,
        @Param('paymentMethodId') paymentMethodId: string,
        @Headers(WEBHOOK_SIGNATURE_HEADER) signature: string | undefined,
        @Req() req: RequestWithRawBody,
        @Res() res: Response,
    ): Promise<void> {
        const result = await this.cryptonlyService.handleWebhook(
            channelToken,
            paymentMethodId,
            req.rawBody,
            signature,
            req,
        );
        res.status(result.status).send(result.message);
    }
}
