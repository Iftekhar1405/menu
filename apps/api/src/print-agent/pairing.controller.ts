import { Body, Controller, Get, Param, Post, Req } from "@nestjs/common";
import {
  pairSchema,
  printerCodeSchema,
  type PairInput,
  type PrinterCodeInput,
} from "@menu/shared";
import type { Request } from "express";
import type { RequestUser } from "../auth/jwt.strategy";
import { CurrentUser, Public } from "../common/decorators";
import { ZodBody } from "../common/zod.pipe";
import { PairingService } from "./pairing.service";

/** The owner's half: a code to type into the app. */
@Controller("businesses/:bid/printer-codes")
export class PrinterCodesController {
  constructor(private readonly pairing: PairingService) {}

  @Post()
  create(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Body(new ZodBody(printerCodeSchema)) body: PrinterCodeInput,
  ) {
    return this.pairing.createCode(user.id, bid, body);
  }

  @Get(":id")
  used(@CurrentUser() user: RequestUser, @Param("bid") bid: string, @Param("id") id: string) {
    return this.pairing.codeUsed(user.id, bid, id);
  }
}

/** The machine's half, before it is anybody. */
@Controller("print-agent/v1/pair")
export class PairController {
  constructor(private readonly pairing: PairingService) {}

  @Public()
  @Post()
  pair(@Body(new ZodBody(pairSchema)) body: PairInput, @Req() req: Request) {
    // Set by Vercel itself, over anything the caller sent. req.ip there is
    // Vercel's own proxy, which would put every shop under one limit.
    const vercel = req.headers["x-vercel-forwarded-for"];
    return this.pairing.pair(body, (Array.isArray(vercel) ? vercel[0] : vercel) ?? req.ip ?? "unknown");
  }
}
