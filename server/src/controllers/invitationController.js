const { parseObjectId, parsePagination } = require("../validators/role.validator");
const {
    validateCreateInvitationPayload,
    validateAcceptInvitationPayload
} = require("../validators/invitation.validator");
const invitationService = require("../services/invitation.service");

const getInvitations = async (req, res, next) => {
    try {
        const pagination = parsePagination(req.query);
        const data = await invitationService.listInvitations(req, pagination);

        return res.status(200).json({
            success: true,
            message: "Invitations retrieved successfully",
            data
        });
    } catch (error) {
        return next(error);
    }
};

const createInvitation = async (req, res, next) => {
    try {
        const payload = validateCreateInvitationPayload(req.body);
        const data = await invitationService.createInvitation(req, payload);

        return res.status(201).json({
            success: true,
            message: "Invitation created successfully",
            data
        });
    } catch (error) {
        return next(error);
    }
};

const acceptInvitation = async (req, res, next) => {
    try {
        const payload = validateAcceptInvitationPayload(req.body);
        const data = await invitationService.acceptInvitation(req, payload);

        return res.status(201).json({
            success: true,
            message: "Invitation accepted successfully",
            data
        });
    } catch (error) {
        return next(error);
    }
};

const revokeInvitation = async (req, res, next) => {
    try {
        const invitationId = parseObjectId(req.params.id, "VALIDATION_ERROR", "Valid invitation identifier is required");
        const invitation = await invitationService.revokeInvitation(req, invitationId);

        return res.status(200).json({
            success: true,
            message: "Invitation revoked successfully",
            data: { invitation }
        });
    } catch (error) {
        return next(error);
    }
};

module.exports = {
    getInvitations,
    createInvitation,
    acceptInvitation,
    revokeInvitation
};
