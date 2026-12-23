import api from "./api.js";

const ERROR_CODE_MESSAGES = {
  UNAUTHORIZED: "Your session has expired. Please sign in again.",
  AUTH_TOKEN_MISSING: "Authentication is required.",
  INVALID_TOKEN: "Your session is no longer valid. Please sign in again.",
  FORBIDDEN: "You do not have permission to perform this action.",
  FEATURE_DISABLED: "This feature is currently disabled for your workspace.",
  SYSTEM_ROLE_PROTECTED: "Built-in system roles cannot be modified or deleted.",
  INSUFFICIENT_PERMISSION_AUTHORITY:
    "You cannot grant permissions or roles beyond your own permissions.",
  SELF_ROLE_CHANGE_FORBIDDEN: "You cannot change your own workspace role.",
  LAST_ADMIN_PROTECTED:
    "At least one active Admin must remain in the workspace.",
  ROLE_IN_USE:
    "This role is assigned to existing users or pending invitations.",
  ROLE_ALREADY_EXISTS: "A role with this name or slug already exists.",
  INVITATION_ALREADY_EXISTS:
    "A pending invitation already exists for this email address.",
  INVITATION_EXPIRED: "This invitation has expired.",
  INVITATION_EMAIL_MISMATCH:
    "The entered email does not match the invitation.",
  INVITATION_ALREADY_ACCEPTED: "This invitation has already been accepted.",
  INVITATION_REVOKED: "This invitation has been revoked.",
  USER_ALREADY_EXISTS: "A user with this email already exists in this tenant.",
};

export function extractRbacError(
  error,
  fallbackMessage = "Request failed. Please try again."
) {
  const status = error?.response?.status ?? null;
  const data = error?.response?.data;
  const code = String(data?.code || error?.code || "").toUpperCase() || null;
  const serverMessage =
    typeof data?.message === "string" && data.message.trim()
      ? data.message.trim()
      : null;

  const message =
    (code && ERROR_CODE_MESSAGES[code]) ||
    serverMessage ||
    (status === 401
      ? ERROR_CODE_MESSAGES.UNAUTHORIZED
      : status === 403
        ? ERROR_CODE_MESSAGES.FORBIDDEN
        : error?.code === "ERR_NETWORK"
          ? "Unable to connect to the workspace server."
          : fallbackMessage);

  return {
    status,
    code,
    message,
    isUnauthorized: status === 401,
    isForbidden: status === 403,
  };
}

export async function getPermissions(client = api) {
  const response = await client.get("/permissions");
  return response.data;
}

export async function getRoles(params = {}, client = api) {
  const response = await client.get("/roles", { params });
  return response.data;
}

export async function createRole(payload, client = api) {
  const response = await client.post("/roles", payload);
  return response.data;
}

export async function updateRole(roleId, payload, client = api) {
  const response = await client.patch(`/roles/${roleId}`, payload);
  return response.data;
}

export async function deleteRole(roleId, client = api) {
  const response = await client.delete(`/roles/${roleId}`);
  return response.data;
}

export async function getUsers(params = {}, client = api) {
  const response = await client.get("/users", { params });
  return response.data;
}

export async function assignUserRole(userId, roleId, client = api) {
  const response = await client.patch(`/users/${userId}/role`, { roleId });
  return response.data;
}

export async function getInvitations(params = {}, client = api) {
  const response = await client.get("/invitations", { params });
  return response.data;
}

export async function createInvitation(payload, client = api) {
  const response = await client.post("/invitations", payload);
  return response.data;
}

export async function revokeInvitation(invitationId, client = api) {
  const response = await client.delete(`/invitations/${invitationId}`);
  return response.data;
}

export async function acceptInvitation(payload, client = api) {
  const response = await client.post("/invitations/accept", payload);
  return response.data;
}

export async function getFeatures(client = api) {
  const response = await client.get("/features");
  return response.data;
}

export async function updateFeature(key, enabled, client = api) {
  const response = await client.patch(`/features/${key}`, { enabled });
  return response.data;
}
