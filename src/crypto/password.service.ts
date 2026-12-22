import { randomBytes } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { argon2id, hash, verify } from 'argon2';
import { Secret } from '../common/sensitive/secret';

const OPTIONS = { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

@Injectable()
export class PasswordService implements OnModuleInit {
  private decoy!: string;

  async onModuleInit(): Promise<void> {
    this.decoy = await hash(randomBytes(32), OPTIONS);
  }

  hash(secret: Secret): Promise<string> {
    return hash(secret.reveal().normalize('NFKC'), OPTIONS);
  }

  async verify(secret: Secret, stored: string): Promise<boolean> {
    try {
      return await verify(stored, secret.reveal().normalize('NFKC'));
    } catch {
      return this.verifyDecoy(secret);
    }
  }

  async verifyDecoy(secret: Secret): Promise<false> {
    await verify(this.decoy, secret.reveal().normalize('NFKC'));
    return false;
  }
}
