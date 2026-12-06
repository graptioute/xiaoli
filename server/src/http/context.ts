import  type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault
} from "fastify";


import type {TypeBoxTypeProvider} from "@fastify/type-provider-typebox";
import type {ServerConfig} from "../config.ts";
import type {AppDb} from '../store/db.ts'
import type {AppRedis} from '../store/redis.ts'
import type {AuthService} from '../domain/auth.service.ts'


export type AppInstance = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  TypeBoxTypeProvider
>

export type RouteContext = {
  config: ServerConfig,
  log: FastifyBaseLogger,
  db?: AppDb,
  redis?: AppRedis,
  authService?: AuthService
}
