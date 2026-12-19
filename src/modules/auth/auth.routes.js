import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { authenticate } from '../../common/auth.js';
import {
  loginHandler,
  logoutHandler,
  meHandler,
  refreshHandler,
} from './auth.controller.js';

const router = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts, please try again later' },
});

router.post('/login', loginLimiter, loginHandler);
router.post('/refresh', refreshHandler);
router.post('/logout', logoutHandler);
router.get('/me', authenticate, meHandler);

export default router;
