import 'dotenv/config';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '../../prisma/generated/client';
import { PrismaMssql } from '@prisma/adapter-mssql';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor() {
    // Delais de transaction relevés (defaut Prisma : 2 s d'attente, 5 s d'execution) :
    // pendant un import en masse, les rafraichissements temps reel des autres ecrans
    // occupent les connexions et la creation suivante echouait en P2028.
    super({
      adapter: new PrismaMssql(process.env.DATABASE_URL as string),
      transactionOptions: { maxWait: 20000, timeout: 30000 },
    });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
