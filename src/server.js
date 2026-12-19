import 'dotenv/config';
import app from './app.js';
import { startBackgroundJobs } from './common/jobs.js';

const port = Number(process.env.PORT) || 3000;

app.listen(port, () => {
  startBackgroundJobs();
  console.log(`Server listening on port ${port}`);
});
