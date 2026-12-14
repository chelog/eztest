import { hasPermission } from '@/lib/rbac/hasPermission';
import { adminUserController } from '@/backend/controllers/admin-user/controller';

/**
 * POST /api/users/[id]/restore
 * Restore a soft-deleted user (admin only)
 * Required permission: users:update
 */
export const POST = hasPermission(
  async (request, context) => {
    const { id } = await context!.params;
    return adminUserController.restoreUser(id);
  },
  'users',
  'update'
);
