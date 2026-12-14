import { hasPermission, checkPermission } from '@/lib/rbac/hasPermission';
import { getSessionUser } from '@/lib/auth/getSessionUser';
import { prisma } from '@/lib/prisma';
import { emailService } from '@/backend/services/email/services';
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';

/**
 * GET /api/users
 * Get all users for project member selection
 * Allowed for: users with users:read permission (ADMIN) and PROJECT_MANAGER/TESTER for member selection
 */
export async function GET(request: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // Allow ADMIN users and any user with users:read permission
    const hasReadPermission = checkPermission(user, 'users:read');
    const isProjectManagerOrTester = user.role?.name === 'PROJECT_MANAGER' || user.role?.name === 'TESTER' || user.role?.name === 'ADMIN';

    if (!hasReadPermission && !isProjectManagerOrTester) {
      return NextResponse.json(
        { error: 'Forbidden' },
        { status: 403 }
      );
    }

    // Deleted (archived) users list — admins only, used for restoring accounts
    const showDeleted = new URL(request.url).searchParams.get('deleted') === 'true';
    if (showDeleted) {
      if (user.role?.name !== 'ADMIN' || !hasReadPermission) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }

      const deletedUsers = await prisma.user.findMany({
        where: { deletedAt: { not: null } },
        include: {
          role: { select: { id: true, name: true } },
          _count: { select: { projects: true, createdProjects: true } },
        },
        orderBy: { deletedAt: 'desc' },
      });

      return NextResponse.json({ data: deletedUsers, error: null });
    }

    // For PROJECT_MANAGER/TESTER, return minimal user data for selection
    // For ADMIN, return full user data
    if (user.role?.name === 'ADMIN' && hasReadPermission) {
      const users = await prisma.user.findMany({
        where: {
          deletedAt: null,
        },
        include: {
          role: {
            select: {
              id: true,
              name: true,
            },
          },
          _count: {
            select: {
              projects: true,
              createdProjects: true,
            },
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
      });

      return NextResponse.json({
        data: users,
        error: null,
      });
    } else {
      // For non-admin users (member selection)
      const users = await prisma.user.findMany({
        where: {
          deletedAt: null,
        },
        select: {
          id: true,
          name: true,
          email: true,
          avatar: true,
        },
        orderBy: {
          name: 'asc',
        },
      });

      return NextResponse.json({
        data: users,
        error: null,
      });
    }
  } catch (error) {
    console.error('Error fetching users:', error);
    return NextResponse.json(
      {
        data: null,
        error: 'Failed to fetch users',
      },
      { status: 500 }
    );
  }
}

/**
 * POST /api/users
 * Create a new user (admin only)
 * Required permission: users:create
 */
export const POST = hasPermission(
  async (request) => {
    try {
      const body = await request.json();
      const { name, email, password, roleId } = body;
      const appUrl = process.env.NEXTAUTH_URL || process.env.APP_URL || 'http://localhost:3000';

      // Validation
      if (!name || !email || !password || !roleId) {
        return NextResponse.json(
          {
            data: null,
            error: 'Name, email, password, and role are required',
          },
          { status: 400 }
        );
      }

      // Check if user already exists (soft-deleted users can be re-created)
      const existingUser = await prisma.user.findUnique({
        where: { email },
      });

      if (existingUser && !existingUser.deletedAt) {
        return NextResponse.json(
          {
            data: null,
            error: 'User with this email already exists',
          },
          { status: 409 }
        );
      }

      // Hash password
      const hashedPassword = await bcrypt.hash(password, 10);

      // Email is unique even for soft-deleted users: reactivate such an account
      // with the new data instead of failing on the unique constraint.
      const userInclude = {
        role: {
          select: {
            id: true,
            name: true,
          },
        },
      };

      const user = existingUser
        ? await prisma.user.update({
            where: { id: existingUser.id },
            data: {
              name,
              password: hashedPassword,
              roleId,
              deletedAt: null,
            },
            include: userInclude,
          })
        : await prisma.user.create({
            data: {
              name,
              email,
              password: hashedPassword,
              roleId,
            },
            include: userInclude,
          });

      // Send invitation email to newly created user (non-blocking, async)
      const sessionUser = await getSessionUser();
      if (sessionUser?.id) {
        emailService
          .sendUserInvitationEmail({
            userId: user.id,
            tempPassword: password,
            invitedByUserId: sessionUser.id,
            appUrl,
          })
          .catch((error) => {
            console.error('Failed to send user invitation email:', error);
          });
      }

      // Remove password from response
      const { password: _, ...userWithoutPassword } = user;

      return NextResponse.json(
        {
          data: userWithoutPassword,
          error: null,
        },
        { status: 201 }
      );
    } catch (error) {
      console.error('Error creating user:', error);
      return NextResponse.json(
        {
          data: null,
          error: 'Failed to create user',
        },
        { status: 500 }
      );
    }
  },
  'users',
  'create'
);
