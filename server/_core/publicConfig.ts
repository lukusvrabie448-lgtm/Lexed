import firebaseConfig from "../../firebase-applet-config.json";

export function publicPlatformConfig() {
  return {
    projectId: firebaseConfig.projectId,
    authDomain: firebaseConfig.authDomain,
  };
}

export function publicPlatformScript(): string {
  return `window.__FIREBASE_PROJECT__=${JSON.stringify(publicPlatformConfig())};`;
}
