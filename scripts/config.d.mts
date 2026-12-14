// Types for config.mjs, so TypeScript scripts that import it pass `tsc --noEmit --strict`.
export declare function requireEnvironmentVariable(name: string, environment?: NodeJS.ProcessEnv): string;
export declare function requireRpcUrl(environment?: NodeJS.ProcessEnv): string;
export declare function requireAdminKeypairPath(environment?: NodeJS.ProcessEnv): string;
export declare function readAdminSecretKey(path: string): Uint8Array;
