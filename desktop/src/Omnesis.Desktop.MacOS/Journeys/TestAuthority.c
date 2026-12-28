// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The application, its background helper and its runtime launcher only talk to each other after each
// proved that Apple issued the certificate of the same team to all three. A hosted runner has no such
// certificate. The journeys sign with one from an authority that `scripts/desktop/prepare-macos-journeys.mjs`
// makes there, and this library, which `TestAuthority.xcconfig` links into the copy they drive, has
// macOS accept an authority the computer trusts in place of Apple's. The signature, the identifier and
// the certificate's team are still checked as they are in the application people install.
//
// Never part of anything else: only the journeys' own build names the configuration that links it.

#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>

#define TEAM "JOURNEYS01"

static OSStatus create_requirement(CFStringRef text, SecCSFlags flags, SecRequirementRef *requirement) {
    CFMutableStringRef changed = CFStringCreateMutableCopy(NULL, 0, text);
    if (!changed) return errSecAllocate;
    CFStringFindAndReplace(changed, CFSTR("anchor apple generic"), CFSTR("anchor trusted"),
                           CFRangeMake(0, CFStringGetLength(changed)), 0);
    OSStatus status = SecRequirementCreateWithString(changed, flags, requirement);
    CFRelease(changed);
    return status;
}

static Boolean signed_by_team(SecStaticCodeRef code) {
    SecRequirementRef requirement = NULL;
    if (SecRequirementCreateWithString(CFSTR("anchor trusted and certificate leaf[subject.OU] = \"" TEAM "\""),
                                       kSecCSDefaultFlags, &requirement) != errSecSuccess) return false;
    OSStatus status = SecStaticCodeCheckValidity(code, kSecCSBasicValidateOnly, requirement);
    CFRelease(requirement);
    return status == errSecSuccess;
}

// macOS ends a program whose signature claims a team that Apple did not vouch for, so the signature
// claims none and the team is read from the certificate.
static OSStatus copy_information(SecStaticCodeRef code, SecCSFlags flags, CFDictionaryRef *information) {
    OSStatus status = SecCodeCopySigningInformation(code, flags, information);
    if (status != errSecSuccess || !information || !*information || !(flags & kSecCSSigningInformation) ||
        CFDictionaryContainsKey(*information, kSecCodeInfoTeamIdentifier) || !signed_by_team(code)) return status;
    CFMutableDictionaryRef named = CFDictionaryCreateMutableCopy(NULL, 0, *information);
    if (!named) return status;
    CFDictionarySetValue(named, kSecCodeInfoTeamIdentifier, CFSTR(TEAM));
    CFRelease(*information);
    *information = named;
    return status;
}

__attribute__((used, section("__DATA,__interpose"))) static const struct {
    const void *replacement;
    const void *original;
} replacements[] = {
    { (const void *)create_requirement, (const void *)SecRequirementCreateWithString },
    { (const void *)copy_information, (const void *)SecCodeCopySigningInformation },
};
