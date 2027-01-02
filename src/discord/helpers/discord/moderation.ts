import { PermissionFlagsBits as P, type GuildMember, type Role } from 'discord.js';
import { GLOW_STAFF_ID, getSupportServerId } from './dev/devAuth.ts';

export function isStaff(actor: GuildMember): boolean {
  return actor.guild.id === getSupportServerId() && actor.roles.cache.has(GLOW_STAFF_ID);
}

export function canTarget(actor: GuildMember, member: GuildMember): boolean {
  return member.guild.id === actor.guild.id && member.id !== actor.id && member.manageable
    && !member.roles.cache.has(GLOW_STAFF_ID) && !member.permissions.has(P.Administrator)
    && actor.roles.highest.comparePositionTo(member.roles.highest) > 0;
}

export function canAssign(actor: GuildMember, role: Role): boolean {
  const staff = actor.guild.roles.cache.get(GLOW_STAFF_ID);
  return !!staff && role.guild.id === actor.guild.id && role.id !== actor.guild.id
    && role.editable && staff.comparePositionTo(role) > 0
    && !role.permissions.any([P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels,
      P.ManageWebhooks, P.BanMembers, P.KickMembers, P.ModerateMembers]);
}

export function needsChange(actor: GuildMember, member: GuildMember, roleId: string, add: boolean): boolean {
  return !member.user.bot && canTarget(actor, member) && member.roles.cache.has(roleId) !== add;
}
