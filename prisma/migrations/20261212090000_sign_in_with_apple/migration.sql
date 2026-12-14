-- "Sign in with Apple" for the iOS app (lib/apple-sign-in.ts).
ALTER TYPE "LoginMethod" ADD VALUE 'APPLE';

ALTER TABLE "User" ADD COLUMN "appleId" TEXT;
ALTER TABLE "User" ADD COLUMN "appleRefreshToken" TEXT;
CREATE UNIQUE INDEX "User_appleId_key" ON "User"("appleId");
