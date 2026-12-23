import { Body, Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { printRequestSchema, type PrintRequestInput } from "@menu/shared";
import type { RequestUser } from "../auth/jwt.strategy";
import { CurrentUser } from "../common/decorators";
import { ZodBody } from "../common/zod.pipe";
import { ProblemsService } from "./problems.service";

/** For the people at the board. Owner and kitchen alike: either may be the one who sees it. */
@Controller("businesses/:bid")
export class ProblemsController {
  constructor(private readonly problems: ProblemsService) {}

  @Get("print-problems")
  list(@CurrentUser() user: RequestUser, @Param("bid") bid: string) {
    return this.problems.list(user.id, bid);
  }

  @Post("print-problems/:eventId/dismiss")
  @HttpCode(204)
  async dismiss(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("eventId") eventId: string,
  ) {
    await this.problems.dismiss(user.id, bid, eventId);
  }

  @Post("print-requests")
  @HttpCode(200)
  printAgain(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Body(new ZodBody(printRequestSchema)) body: PrintRequestInput,
  ) {
    return this.problems.printAgain(user.id, bid, body);
  }
}
