// Optional local shortcut for a side-by-side trial. Pin the exact installed
// Freevibe.app, including any local UI update. Not part of either installer.
#import <AppKit/AppKit.h>
#import <Security/Security.h>
#include <signal.h>
#include <errno.h>
#ifndef TRIAL_CDHASH
#error Pin the signed trial before compiling
#endif
static BOOL verified(NSURL *url) {
    if (![url.path isEqual:url.URLByResolvingSymlinksInPath.path]) return NO;
    SecStaticCodeRef code = NULL;
    if (SecStaticCodeCreateWithPath((__bridge CFURLRef)url, kSecCSDefaultFlags, &code) != errSecSuccess) return NO;
    CFDictionaryRef data = NULL;
    BOOL ok = NO;
    if (SecCodeCopySigningInformation(code, kSecCSSigningInformation, &data) == errSecSuccess && data) {
        NSDictionary *signing = CFBridgingRelease(data);
        NSData *hash = signing[(__bridge NSString *)kSecCodeInfoUnique];
        NSMutableString *hex = [NSMutableString string];
        const uint8_t *bytes = hash.bytes;
        for (NSUInteger i = 0; i < hash.length; i++) [hex appendFormat:@"%02x", bytes[i]];
        ok = [hex isEqualToString:@TRIAL_CDHASH] &&
             SecStaticCodeCheckValidity(code, kSecCSStrictValidate | kSecCSCheckNestedCode, NULL) == errSecSuccess;
    }
    CFRelease(code);
    return ok;
}
static void problem(NSString *reason) {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"No se pudo abrir FreeVibe 0.7.2";
    alert.informativeText = reason;
    [alert addButtonWithTitle:@"Cerrar"];
    [alert runModal];
}
// The two versions use the same schema. Share one directory only when it is
// unoccupied. Never read or duplicate keys, chat contents or project paths.
typedef NS_ENUM(NSInteger, Route) { UsePrevious, UseSeparate, AskSeparate, AskProfile };
static Route route(BOOL previous, BOOL busy, BOOL separate) {
    if (busy) return AskSeparate;
    if (!previous) return UseSeparate;
    return separate ? AskProfile : UsePrevious;
}
static NSURL *directory(NSURL *parent,NSString *path) {
    return [parent URLByAppendingPathComponent:path isDirectory:YES];
}
static BOOL exists(NSURL *dir) {
    BOOL isFolder=NO;
    return [NSFileManager.defaultManager fileExistsAtPath:dir.path isDirectory:&isFolder] && isFolder;
}
static BOOL busyProfile(NSURL *profile) {
    NSString *path = [[profile URLByAppendingPathComponent:@"SingletonLock"] path];
    NSString *owner = [NSFileManager.defaultManager destinationOfSymbolicLinkAtPath:path error:nil];
    if (!owner) return [NSFileManager.defaultManager fileExistsAtPath:path];
    int pid = [[owner componentsSeparatedByString:@"-"].lastObject intValue];
    // Signal 0 checks whether a lock owner is still alive. It never signals it.
    return pid < 2 || kill(pid,0) == 0 || errno != ESRCH;
}
static BOOL safe(NSURL *profile) {
    return profile && [profile.path isEqual:profile.URLByResolvingSymlinksInPath.path] &&
        [[profile URLByAppendingPathComponent:@"Workspace"].path isEqual:[profile URLByAppendingPathComponent:@"Workspace"].URLByResolvingSymlinksInPath.path];
}
static NSURL *chooseProfile(NSURL *support,BOOL olderOpen,BOOL silent) {
    NSURL *standard=directory(support,@"Freevibe");
    NSURL *previous=directory(standard,@"Escritorio 0.6.2");
    NSURL *older=directory(standard,@"Escritorio 0.7");
    NSURL *last=directory(standard,@"Escritorio 0.7.1");
    NSURL *separate=directory(standard,@"Escritorio 0.7.2");
    if (!exists(directory(previous,@"Workspace")) && exists(directory(standard,@"Workspace"))) previous=standard;
    if (!safe(previous) || !safe(older) || !safe(last) || !safe(separate)) {
        if (!silent) problem(@"Comprueba la ubicación de los datos de FreeVibe.");
        return nil;
    }
    BOOL hasPrevious=exists(directory(previous,@"Workspace"));
    BOOL hasOlder=exists(directory(older,@"Workspace"));
    BOOL hasSeparate=exists(directory(separate,@"Workspace"));
    BOOL hasLast=exists(directory(last,@"Workspace"));
    BOOL busy=olderOpen || busyProfile(previous) || busyProfile(older) || busyProfile(last);
    NSInteger legacyCount=hasPrevious+hasOlder+hasLast;
    if (!busy && legacyCount==1 && !hasSeparate) return hasLast ? last : hasOlder ? older : previous;
    Route next=route(legacyCount>0,busy,hasSeparate || legacyCount>1);
    if (next==UsePrevious) return previous;
    if (next==UseSeparate) return separate;
    if (silent) return nil;
    NSAlert *prompt=[[NSAlert alloc] init];
    if (next==AskSeparate) {
        prompt.messageText=@"Ya tienes otra versión de FreeVibe abierta";
        prompt.informativeText=@"Puedes probar la 0.7.2 con un historial y ajustes separados. Para usar tus chats y ajustes habituales, guarda tu trabajo, cierra la otra versión y vuelve a abrir este acceso. No se moverá ningún proyecto.";
        [prompt addButtonWithTitle:@"Abrir por separado"];
        [prompt addButtonWithTitle:@"Cancelar"];
        return [prompt runModal]==NSAlertFirstButtonReturn ? separate : nil;
    }
    prompt.messageText=@"¿Dónde quieres continuar en FreeVibe 0.7.2?";
    prompt.informativeText=@"Cada perfil conserva sus chats y ajustes. Si abriste una versión por separado, elige el perfil de esa versión para continuar donde lo dejaste.";
    NSMutableArray<NSURL *> *profiles=[NSMutableArray array];
    if (hasPrevious) { [prompt addButtonWithTitle:@"Perfil habitual"]; [profiles addObject:previous]; }
    if (hasOlder) { [prompt addButtonWithTitle:@"Perfil separado de 0.7"]; [profiles addObject:older]; }
    if (hasLast) { [prompt addButtonWithTitle:@"Perfil separado de 0.7.1"]; [profiles addObject:last]; }
    if (hasSeparate) { [prompt addButtonWithTitle:@"Perfil separado de 0.7.2"]; [profiles addObject:separate]; }
    [prompt addButtonWithTitle:@"Cancelar"];
    NSInteger choice=[prompt runModal]-NSAlertFirstButtonReturn;
    return choice>=0 && choice<(NSInteger)profiles.count ? profiles[choice] : nil;
}
int main(int argc, const char **argv) {
    @autoreleasepool {
        NSURL *base = NSBundle.mainBundle.bundleURL.URLByDeletingLastPathComponent;
        NSURL *target = [base URLByAppendingPathComponent:@"FreeVibe-0.7.2/FreeVibe.app" isDirectory:YES];
        BOOL ok = verified(target) && [[[NSBundle bundleWithURL:target] objectForInfoDictionaryKey:@"CFBundleShortVersionString"] isEqual:@"0.7.2"];
        if (argc == 2 && !strcmp(argv[1], "--check-policy")) {
            return route(NO,NO,NO)==UseSeparate && route(YES,NO,NO)==UsePrevious &&
                route(YES,YES,NO)==AskSeparate && route(NO,YES,YES)==AskSeparate &&
                route(YES,NO,YES)==AskProfile && route(NO,NO,YES)==UseSeparate ? 0 : 6;
        }
        if (argc == 2 && !strcmp(argv[1], "--check")) return ok ? 0 : 7;
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        if (!ok) {
            problem(@"No se encuentra la copia verificada. Mantén este acceso junto a la carpeta FreeVibe-0.7.2.");
            return 7;
        }
        NSURL *support = [[NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask] firstObject];
        BOOL silent = argc == 2 && !strcmp(argv[1], "--background");
        BOOL olderOpen = NO;
        for (NSRunningApplication *other in [NSRunningApplication runningApplicationsWithBundleIdentifier:@"dev.freevibe.desktop"]) {
            if (other.terminated) continue;
            if ([other.bundleURL.URLByResolvingSymlinksInPath.path isEqual:target.path]) {
                if (!silent) [other activateWithOptions:0];
                return 0;
            }
            olderOpen = YES;
        }
        NSURL *profile = chooseProfile(support,olderOpen,silent);
        if (!profile) return 0;
        if (busyProfile(profile)) {
            if (!silent) problem(@"Este perfil sigue en uso. Espera a que termine de cerrarse y vuelve a intentarlo.");
            return 8;
        }
        NSWorkspaceOpenConfiguration *options = [NSWorkspaceOpenConfiguration configuration];
        options.createsNewApplicationInstance = YES;
        options.activates = !silent;
        options.arguments = @[[@"--user-data-dir=" stringByAppendingString:profile.path]];
        options.environment = @{@"FREEVIBE_LANG":@"es", @"FREEVIBE_HOME":@"", @"FREEVIBE_NO_UPDATE_CHECK":@"1"};
        [NSWorkspace.sharedWorkspace openApplicationAtURL:target configuration:options
            completionHandler:^(NSRunningApplication *running, NSError *error) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (error || !running) problem(@"Comprueba que la carpeta FreeVibe-0.7.2 sigue disponible y vuelve a intentarlo.");
                    [NSApp terminate:nil];
                });
            }];
        [app run];
    }
    return 0;
}
