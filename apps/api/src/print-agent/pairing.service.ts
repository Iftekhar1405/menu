import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { PairInput, PairResponse, PrinterCode, PrinterCodeInput } from "@menu/shared";
import { BusinessesService } from "../businesses/businesses.service";
import { TooManyRequestsException } from "../common/exceptions";
import { PrismaService } from "../prisma/prisma.service";
import { newCode, newToken, sha256 } from "./secrets";

const CODE_TTL_MS = 10 * 60_000;
const isUuid = (s: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);

@Injectable()
export class PairingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businesses: BusinessesService,
  ) {}

  /** Owner only: whoever holds a code can add a machine that reads orders. */
  async createCode(userId: string, businessId: string, body: PrinterCodeInput): Promise<PrinterCode> {
    await this.businesses.assertAccess(userId, businessId, { allow: ["owner"] });
    const stationId = "stationId" in body ? body.stationId : null;
    if (stationId) {
      const station = await this.prisma.db.printStation.findFirst({
        where: { id: stationId, businessId, revokedAt: null },
        select: { id: true },
      });
      if (!station) throw new NotFoundException("Printer PC not found");
    }

    const code = newCode();
    const expiresAt = new Date(Date.now() + CODE_TTL_MS);
    const { id } = await this.prisma.db.printPairingCode.create({
      select: { id: true },
      data: {
        businessId,
        stationId,
        name: "name" in body ? body.name : null,
        codeHash: sha256(code),
        expiresAt,
      },
    });
    return { id, code, expiresAt: expiresAt.toISOString() };
  }

  /** How the settings page notices that somebody has typed it in. */
  async codeUsed(userId: string, businessId: string, id: string): Promise<{ used: boolean }> {
    await this.businesses.assertAccess(userId, businessId, { allow: ["owner"] });
    const code = isUuid(id)
      ? await this.prisma.db.printPairingCode.findFirst({ where: { id, businessId }, select: { usedAt: true } })
      : null;
    if (!code) throw new NotFoundException("Code not found");
    return { used: code.usedAt !== null };
  }

  /**
   * Trades a code for a token. Nobody is signed in here, so there is no
   * tenant transaction: the function commits by itself, which is what keeps a
   * failed attempt on record after this throws.
   */
  async pair(body: PairInput, ip: string): Promise<PairResponse> {
    const token = newToken();
    const [r] = await this.prisma.db.$queryRaw<
      { ok: boolean; reason: string | null; stationId: string; stationName: string }[]
    >`
      SELECT ok, reason, station_id AS "stationId", station_name AS "stationName"
      FROM redeem_pairing_code(${sha256(body.code)}, ${sha256(token)}, ${sha256(ip)},
                               ${body.platform}, ${body.appVersion})`;
    if (r!.reason === "rate_limited") {
      throw new TooManyRequestsException("Too many wrong codes. Try again in ten minutes.");
    }
    if (!r!.ok) {
      throw new BadRequestException(
        "That code is wrong or has expired. Make a new one in Settings → Printing.",
      );
    }
    return { token, stationId: r!.stationId, stationName: r!.stationName };
  }
}
