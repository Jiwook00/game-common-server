// 커밋 전 훅은 개발자 컴퓨터에만 필요하다. 배포(Vercel)·CI 설치에서는 건너뛴다.
// Vercel은 Root Directory(apps/api, apps/web) 기준으로 설치해 husky가 없을 수 있다.
if (process.env.VERCEL || process.env.CI) process.exit(0);

const { default: husky } = await import("husky");
const message = husky();
if (message) console.log(message);
