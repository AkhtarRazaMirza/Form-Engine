import * as JWT from 'jsonwebtoken'
import { db, eq, and } from '@repo/database'
import { usersTable } from '@repo/database/models/user'
import {
    logger,
    isDevelopmentRuntime as isConfirmedDevelopmentRuntime,
    getSafeErrorMetadata,
} from '@repo/logger'
import {
    type CreateUserWithEmailAndPasswordInputType,
    type GenerateUserTokenPayloadType,
    type SignInUserWithEmailAndPasswordInputType,
    type UpdateProfileInputType,
    createUserWithEmailAndPasswordInput,
    generateUserTokenPayload,
    signInUserWithEmailAndPasswordInput,
    updateProfileInput,
} from './model'
import { env } from '../env'
import {
    hashPassword,
    verifyPassword,
    dummyVerifyPassword,
    computeLegacyHash,
    parseScryptHash,
    timingSafeCompare,
} from './password'

/** Mask email address for logging without leaking sensitive personal identifiers */
function sanitizeEmailForLog(email: string): string {
    const parts = email.split('@')
    if (parts.length !== 2) return '***'
    const [local, domain] = parts
    const masked = local!.length <= 2 ? '*'.repeat(local!.length) : `${local![0]}***${local![local!.length - 1]}`
    return `${masked}@${domain}`
}

/**
 * Only treat the runtime as development when explicitly and reliably confirmed.
 * Delegates to the shared @repo/logger helper with startup env.NODE_ENV.
 */
function isUserServiceDevelopmentRuntime(): boolean {
    return isConfirmedDevelopmentRuntime({ startupNodeEnv: env.NODE_ENV })
}

const JWT_ALGORITHM = 'HS256' as const
const JWT_EXPIRES_IN = '7d' as const

class UserService {

    private async getUserByEmail(email: string) {
        const result = await db.select().from(usersTable).where(eq(usersTable.email, email))
        if (!result || result.length === 0) return null
        return result[0]!
    }

    private async generateUserToken(payload: GenerateUserTokenPayloadType) {
        const { id } = await generateUserTokenPayload.parseAsync(payload)
        const token = JWT.sign({ id }, env.JWT_SECRET, {
            algorithm: JWT_ALGORITHM,
            expiresIn: JWT_EXPIRES_IN,
        })
        return { token }
    }

    private async verifyUserToken(token: string): Promise<GenerateUserTokenPayloadType> {
        try {
            const decoded = JWT.verify(token, env.JWT_SECRET, {
                algorithms: [JWT_ALGORITHM],
                maxAge: JWT_EXPIRES_IN,
            })
            if (typeof decoded === 'object' && decoded !== null && 'iat' in decoded) {
                const iat = (decoded as { iat?: unknown }).iat
                // Reject tokens with timestamps in the future beyond acceptable clock skew tolerance (60s)
                if (typeof iat === 'number' && iat > Math.floor(Date.now() / 1000) + 60) {
                    throw new Error('Token issued in the future')
                }
            }
            const parsed = generateUserTokenPayload.safeParse(decoded)
            if (!parsed.success) {
                throw new Error('Malformed token payload')
            }
            return parsed.data
        } catch {
            throw new Error('Invalid or expired token')
        }
    }

    public async getUserInfoById(id: string) {
        const user = await db.select({
            id: usersTable.id,
            email: usersTable.email,
            fullName: usersTable.fullName,
            profileImageUrl: usersTable.profileImageUrl,
        }).from(usersTable).where(eq(usersTable.id, id))

        if (!user || user.length === 0) throw new Error(`User with ID ${id} does not exists`)

        return user[0]!
    }

    public async createUserWithEmailAndPassword(payload: CreateUserWithEmailAndPasswordInputType) {
        const { fullName, email, password } = await createUserWithEmailAndPasswordInput.parseAsync(payload)

        // Check if user is already existing or not
        const existingUserWithEmail = await this.getUserByEmail(email)
        if (existingUserWithEmail) throw new Error(`user with email ${email} already exists`)

        // Securely hash password with scrypt
        const { hash, salt } = await hashPassword(password)

        // Create user in DB
        const userInsertResult = await db.insert(usersTable).values({
            email,
            fullName,
            password: hash,
            salt,
        }).returning({
            id: usersTable.id
        })

        if (!userInsertResult || userInsertResult.length === 0 || !userInsertResult[0]?.id) {
            throw new Error(`something went wrong while creating a user`)
        }

        const userId = userInsertResult[0].id
        const { token } = await this.generateUserToken({ id: userId })

        return {
            id: userId,
            token
        }
    }

    public async signInUserWithEmailAndPassword(payload: SignInUserWithEmailAndPasswordInputType) {
        const { email, password } = await signInUserWithEmailAndPasswordInput.parseAsync(payload)

        const existingUser = await this.getUserByEmail(email)
        if (!existingUser) {
            logger.warn('Sign-in failed: user not found', { email: sanitizeEmailForLog(email) })
            await dummyVerifyPassword(password)
            // Generic error prevents user enumeration
            throw new Error('Invalid email address or password')
        }

        if (!existingUser.password || !existingUser.salt) {
            logger.warn('Sign-in failed: account has no password credentials', { userId: existingUser.id })
            await dummyVerifyPassword(password)
            // Generic error prevents user enumeration
            throw new Error('Invalid email address or password')
        }

        const verification = await verifyPassword(password, existingUser.password, existingUser.salt)

        if (!verification.valid) {
            logger.warn('Sign-in failed: incorrect password', { userId: existingUser.id })
            // Timing leakage mitigation:
            // If verification failed on a legacy HMAC hash or a malformed hash, scrypt was NOT run.
            // Execute dummy scrypt verification so that failure timing matches scrypt failures (~130ms),
            // mitigating observable timing differences between legacy accounts and current accounts.
            if (verification.algorithm === 'legacy' || verification.algorithm === 'invalid') {
                await dummyVerifyPassword(password)
            }
            throw new Error('Invalid email address or password')
        }

        // Case A: Transparently upgrade legacy or older scrypt hash
        if (verification.needsUpgrade) {
            try {
                const { hash: newHash, salt: newSalt } = await hashPassword(password)
                // Atomic optimistic concurrency check:
                // Only update if both password AND salt in database still match the verified legacy/old record.
                // Legacy verification relies on salt as the HMAC key; comparing both prevents race conditions.
                const updated = await db
                    .update(usersTable)
                    .set({
                        password: newHash,
                        salt: newSalt,
                    })
                    .where(
                        and(
                            eq(usersTable.id, existingUser.id),
                            eq(usersTable.password, existingUser.password),
                            eq(usersTable.salt, existingUser.salt)
                        )
                    )
                    .returning({ id: usersTable.id })

                if (updated && updated.length > 0) {
                    logger.info('Transparently upgraded user password hash to scrypt', { userId: existingUser.id })
                    // CONCURRENCY BOUNDARY AFTER SUCCESSFUL LEGACY UPGRADE:
                    // The conditional UPDATE has committed the new scrypt hash to the database,
                    // guaranteeing that the credentials verified in this request were atomic with the database state.
                    //
                    // Concurrency Boundary & Inherent Limitation:
                    // In the subsequent execution window between this committed UPDATE and token issuance (generateUserToken):
                    // 1. Any password change or credential rotation committed BEFORE the UPDATE is caught by the
                    //    WHERE clause (which checks id, password, and salt), preventing this update from succeeding.
                    // 2. However, if an administrative password reset or user credential change is committed AFTER
                    //    this UPDATE succeeds but BEFORE generateUserToken returns, the current call stack will still
                    //    issue the 7-day JWT because the user ID was already authenticated and verified.
                    // 3. Immediately invalidating in-flight or newly issued JWTs upon subsequent password resets
                    //    requires an out-of-scope session revocation list or token credential-versioning system.
                    //    Phase 1 preserves the existing stateless JWT contract while ensuring zero race conditions
                    //    during the upgrade itself.
                } else {
                    // Row was not updated because existingUser.password or salt no longer matches the database.
                    // This happens if:
                    // 1) A concurrent login already upgraded the hash, OR
                    // 2) A concurrent password reset / change replaced the credentials.
                    // We must re-fetch and re-verify against the fresh database record to ensure
                    // an old/revoked password cannot obtain a session token.
                    const freshUser = await this.getUserByEmail(email)
                    if (!freshUser || !freshUser.password || !freshUser.salt) {
                        throw new Error('Invalid email address or password')
                    }
                    const freshVerification = await verifyPassword(password, freshUser.password, freshUser.salt)
                    if (!freshVerification.valid) {
                        logger.warn('Sign-in aborted: password changed concurrently during legacy upgrade', { userId: existingUser.id })
                        throw new Error('Invalid email address or password')
                    }
                }
            } catch (upgradeError) {
                // Fail closed: never issue a JWT if the database upgrade or re-verification encounters an error
                if (upgradeError instanceof Error && upgradeError.message === 'Invalid email address or password') {
                    throw upgradeError
                }
                const errorMeta = getSafeErrorMetadata(upgradeError)
                logger.error('Failed transparent upgrade of password hash, aborting sign-in', {
                    event: 'password_upgrade_db_error',
                    userId: existingUser.id,
                    ...errorMeta,
                    ...(isUserServiceDevelopmentRuntime() && upgradeError instanceof Error
                        ? { errorMessage: upgradeError.message }
                        : {}),
                })
                throw new Error('Authentication failed due to database error. Please try again.')
            }
        } else {
            // Case B: Existing hash already uses current scrypt parameters (needsUpgrade === false).
            // Post-verification credential confirmation:
            // Verifies that database credentials (password and salt) have not been replaced or deleted
            // concurrently during the ~130ms scrypt computation window before issuing a token.
            //
            // GUARANTEE & LIMITATIONS:
            // - A password change committed before this credential confirmation is detected and blocks login.
            // - A password change occurring after this confirmation (during JWT signing) is outside this check's scope.
            // - Immediate invalidation of already-issued tokens requires a separate session-revocation or
            //   credential-versioning architecture.
            try {
                const credentialCheck = await db
                    .select({ id: usersTable.id })
                    .from(usersTable)
                    .where(
                        and(
                            eq(usersTable.id, existingUser.id),
                            eq(usersTable.password, existingUser.password),
                            eq(usersTable.salt, existingUser.salt)
                        )
                    )

                if (!credentialCheck || credentialCheck.length === 0) {
                    // Credentials were changed/reset concurrently during scrypt verification
                    logger.warn('Sign-in aborted: password changed concurrently during scrypt verification', { userId: existingUser.id })
                    throw new Error('Invalid email address or password')
                }
            } catch (checkError) {
                // Fail closed on any database error or credential mismatch
                if (checkError instanceof Error && checkError.message === 'Invalid email address or password') {
                    throw checkError
                }
                const errorMeta = getSafeErrorMetadata(checkError)
                logger.error('Database error during credential confirmation, aborting sign-in', {
                    event: 'credential_confirmation_db_error',
                    userId: existingUser.id,
                    ...errorMeta,
                    ...(isUserServiceDevelopmentRuntime() && checkError instanceof Error
                        ? { errorMessage: checkError.message }
                        : {}),
                })
                throw new Error('Authentication failed due to database error. Please try again.')
            }
        }

        const { token } = await this.generateUserToken({ id: existingUser.id })

        return {
            id: existingUser.id,
            token
        }
    }

    public async verifyAndDecodeUserToken(token: string) {
        const { id } = await this.verifyUserToken(token)
        return { id }
    }

    /** Profile display data only — credentials and sessions are untouched. */
    public async updateProfile(payload: UpdateProfileInputType) {
        const { id, fullName } = await updateProfileInput.parseAsync(payload)

        const result = await db
            .update(usersTable)
            .set({ fullName })
            .where(eq(usersTable.id, id))
            .returning({ id: usersTable.id })

        if (!result || result.length === 0) throw new Error(`User with ID ${id} does not exists`)

        return { id: result[0]!.id }
    }

}

export default UserService
export {
    hashPassword,
    verifyPassword,
    dummyVerifyPassword,
    computeLegacyHash,
    parseScryptHash,
    timingSafeCompare,
}
