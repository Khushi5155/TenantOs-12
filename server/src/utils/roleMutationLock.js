/**
 * Coordinates transactions that create or remove references to a role.
 * Every role assignment, pending invitation creation/revocation/acceptance,
 * and role deletion must use this helper in its transaction.
 */
async function lockRoleForMutation(Role, roleId, session) {
    const role = await Role.findOneAndUpdate(
        {
            _id: roleId
        },
        {
            $inc: { activityVersion: 1 }
        },
        {
            new: true,
            session,
            runValidators: true
        }
    );

    return role;
}

module.exports = {
    lockRoleForMutation
};
