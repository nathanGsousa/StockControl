import type { Request, Response, NextFunction } from 'express';
import { getDb } from '../db/connection.ts';
import { verifySessionToken } from '../services/authService.ts';
import type { PermissionKey } from '../../shared/permissions.ts';
import type { CompanyModality, UserPublic } from '../../shared/types.ts';

export interface AuthenticatedRequest extends Request {
  user?: UserPublic;
  companyId?: number;
  authToken?: string;
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length > 0 ? token : null;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Autenticação necessária.' });
    return;
  }

  const db = getDb();
  const user = verifySessionToken(db, token);
  if (!user) {
    res.status(401).json({ error: 'Sessão inválida, expirada ou revogada.' });
    return;
  }

  // Optional header guard against cross-company tampering from stale UI state
  const headerCompanyId = req.headers['x-company-id'];
  if (headerCompanyId !== undefined) {
    const parsed = Number(headerCompanyId);
    if (Number.isFinite(parsed) && parsed !== user.company_id) {
      res.status(403).json({
        error: 'Isolamento multiempresa: o contexto da requisição não pertence à empresa da sessão.',
      });
      return;
    }
  }

  req.user = user;
  req.companyId = user.company_id;
  req.authToken = token;
  next();
}

export function requirePermission(permission: PermissionKey) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Autenticação necessária.' });
      return;
    }
    if (!req.user.permissions.includes(permission)) {
      res.status(403).json({
        error: 'Acesso negado. Seu perfil não possui permissão para esta operação.',
      });
      return;
    }
    next();
  };
}

export function requireModality(modality: CompanyModality) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Autenticação necessária.' });
      return;
    }
    if (req.user.company_modality !== modality) {
      res.status(409).json({
        error:
          modality === 'integrated'
            ? 'Esta operação exige a modalidade Gestão Integrada (estoque + PDV ativos).'
            : 'Esta operação é específica da modalidade Gestão Exclusivamente Financeira.',
      });
      return;
    }
    next();
  };
}
