// Loaded into every program of a bench computer (LD_PRELOAD). It gives that computer its own clock, its
// own folders and its own network, without any right on this machine. Nothing here is part of the product.
//
// Clock    both clocks are lines over this machine's clock: a starting point and a pace. A sleep moves only the
//          wall clock on, as on a paused guest. With a pace above 1 a whole computer lives faster: its clocks run
//          faster and its waits end sooner. File times follow the clock that was valid when a file was written.
// Folders  a table of (seen path -> true path). A path that is in no row does not exist when the table is
//          strict, which is how a bubblewrap view looks from inside.
// Network  names and connections go to the bench's front door and nowhere else. Cut means cut.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <ifaddrs.h>
#include <limits.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <pwd.h>
#include <semaphore.h>
#include <signal.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/inotify.h>
#include <sys/select.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/statvfs.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/utsname.h>
#include <sys/xattr.h>
#include <time.h>
#include <unistd.h>
#include <utime.h>

#define EXPORT __attribute__((visibility("default")))
#define MAGIC 0x314e4247u
#define NS 1000000000LL

struct step { int64_t at, seen, pace; };
struct host { char name[104]; uint32_t ip; uint32_t pad; };
struct ctl {
  uint32_t magic, version;
  int64_t mono_at, mono_seen, pace;
  uint32_t net, port, nsteps, nhosts;
  char user[32], home[128], hostname[64], ca[512];
  struct step steps[1024];
  struct host hosts[32];
};
struct mount { char *virt; size_t vl; char *real; size_t rl; int ro, hide; };

static struct ctl *ctl;
static struct mount *mounts;
static int nmounts, strict, nonet;
static char *so_path, *ctl_path, *map_path, *ca_path;
static char *root_path;
static size_t root_len;
static volatile int ready;

#define REAL(ret, name, ...) \
  static ret (*real_##name)(__VA_ARGS__); \
  if (!real_##name) real_##name = (ret (*)(__VA_ARGS__))dlsym(RTLD_NEXT, #name)

// The system call itself, past the table of folders.
static int open_true(const char *path, int flags) {
  static long (*real_call)(long, ...);
  if (!real_call) real_call = (long (*)(long, ...))dlsym(RTLD_NEXT, "syscall");
  return (int)real_call(SYS_openat, AT_FDCWD, path, flags | O_CLOEXEC, 0);
}

static int by_length(const void *a, const void *b) {
  const struct mount *x = a, *y = b;
  return x->vl == y->vl ? 0 : x->vl < y->vl ? 1 : -1;
}

static void load_map(void) {
  int fd = open_true(map_path, O_RDONLY);
  if (fd < 0) return;
  char *text = NULL;
  size_t size = 0, room = 0;
  for (;;) {
    if (room - size < 4096) text = realloc(text, room = room * 2 + 8192);
    ssize_t n = read(fd, text + size, room - size - 1);
    if (n <= 0) break;
    size += (size_t)n;
  }
  close(fd);
  if (!text) return;
  text[size] = 0;
  char *save = NULL;
  for (char *line = strtok_r(text, "\n", &save); line; line = strtok_r(NULL, "\n", &save)) {
    if (!strcmp(line, "strict")) { strict = 1; continue; }
    if (!strcmp(line, "nonet")) { nonet = 1; continue; }
    if (!strncmp(line, "root\t", 5)) { root_path = strdup(line + 5); root_len = strlen(root_path); continue; }
    char *virt = strchr(line, '\t');
    if (!virt) continue;
    *virt++ = 0;
    char *real = strchr(virt, '\t');
    if (!real) continue;
    *real++ = 0;
    mounts = realloc(mounts, sizeof *mounts * (size_t)(nmounts + 1));
    struct mount *m = &mounts[nmounts++];
    m->virt = strdup(virt); m->vl = strlen(virt);
    m->real = strdup(real); m->rl = strlen(real);
    m->ro = strchr(line, 'r') != NULL; m->hide = strchr(line, 'h') != NULL;
  }
  free(text);
  if (nmounts) qsort(mounts, (size_t)nmounts, sizeof *mounts, by_length);
}

static void init(void) {
  if (ready) return;
  ready = 1;
  const char *so = getenv("GB_SO"), *c = getenv("GB_CTL"), *m = getenv("GB_MAP");
  if (!so || !c || !m) return;
  so_path = strdup(so); ctl_path = strdup(c); map_path = strdup(m);
  int fd = open_true(ctl_path, O_RDONLY);
  if (fd >= 0) {
    void *at = mmap(NULL, sizeof(struct ctl), PROT_READ, MAP_SHARED, fd, 0);
    close(fd);
    if (at != MAP_FAILED && ((struct ctl *)at)->magic == MAGIC) ctl = at;
  }
  load_map();
  const char *ca = getenv("GB_CA");
  if (ca) ca_path = strdup(ca);
  else if (ctl && ctl->ca[0]) ca_path = ctl->ca;
  // The program must not see the bench. Its children get these again in with_bench.
  unsetenv("GB_SO"); unsetenv("GB_CTL"); unsetenv("GB_MAP"); unsetenv("GB_CA"); unsetenv("LD_PRELOAD");
}
__attribute__((constructor)) static void start(void) { init(); }

// ---------------------------------------------------------------- folders

static void normal(const char *in, char *out, size_t room) {
  size_t n = 0;
  const char *p = in;
  while (*p) {
    while (*p == '/') p++;
    const char *e = p;
    while (*e && *e != '/') e++;
    size_t len = (size_t)(e - p);
    if (len == 0 || (len == 1 && p[0] == '.')) { p = e; continue; }
    if (len == 2 && p[0] == '.' && p[1] == '.') {
      while (n > 0 && out[n - 1] != '/') n--;
      if (n > 0) n--;
      p = e; continue;
    }
    if (n + len + 2 >= room) break;
    out[n++] = '/';
    memcpy(out + n, p, len);
    n += len;
    p = e;
  }
  if (n == 0) out[n++] = '/';
  else if (p > in && p[-1] == '/' ) out[n++] = '/';
  out[n] = 0;
}

static int under(const char *path, const char *dir, size_t len) {
  if (len == 1 && dir[0] == '/') return 1;
  return !strncmp(path, dir, len) && (path[len] == 0 || path[len] == '/');
}

static const char *see(const char *path, char *buf, int write_, int *no) {
  init();
  *no = 0;
  if (!path || path[0] != '/' || !nmounts) return path;
  char tidy[PATH_MAX];
  const char *p = path;
  if (strstr(path, "//") || strstr(path, "/.")) { normal(path, tidy, sizeof tidy); p = tidy; }
  if (root_path && under(p, root_path, root_len)) return path;
  for (int i = 0; i < nmounts; i++) {
    const struct mount *m = &mounts[i];
    if (!under(p, m->virt, m->vl)) continue;
    if (m->hide) break;
    if (write_ && m->ro) { *no = EROFS; return path; }
    const char *rest = m->vl == 1 ? p : p + m->vl;
    snprintf(buf, PATH_MAX, "%s%s", m->rl == 1 ? "" : m->real, rest);
    if (!buf[0]) strcpy(buf, "/");
    return buf;
  }
  int hidden = strict;
  for (int i = 0; !hidden && i < nmounts; i++) if (mounts[i].hide && under(p, mounts[i].virt, mounts[i].vl)) hidden = 1;
  if (!hidden) return path;
  snprintf(buf, PATH_MAX, "/gb-nothing-here%s", p);
  return buf;
}

static int back(const char *real, char *out, size_t room) {
  const struct mount *best = NULL;
  for (int i = 0; i < nmounts; i++) {
    const struct mount *m = &mounts[i];
    if (m->hide || !under(real, m->real, m->rl)) continue;
    if (!best || m->rl > best->rl) best = m;
  }
  if (!best) return 0;
  const char *rest = best->rl == 1 ? real : real + best->rl;
  snprintf(out, room, "%s%s", best->vl == 1 && *rest ? "" : best->virt, rest);
  return 1;
}

#define SEE(path, w) \
  char gb_buf[PATH_MAX]; int gb_no; const char *gb_path = see(path, gb_buf, w, &gb_no); \
  if (gb_no) { errno = gb_no; return -1; }
#define SEE2(path, w) \
  char gb_buf2[PATH_MAX]; int gb_no2; const char *gb_path2 = see(path, gb_buf2, w, &gb_no2); \
  if (gb_no2) { errno = gb_no2; return -1; }
#define WRITES(flags) (((flags) & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC)) != 0)
#define MODE_ARG mode_t mode = 0; if (flags & (O_CREAT | __O_TMPFILE)) { va_list ap; va_start(ap, flags); mode = (mode_t)va_arg(ap, int); va_end(ap); }

// How long the computer has been up, in its own time: faster than the machine's below, and standing still while it sleeps.
static int uptime_file(const char *path) {
  if (!path || strcmp(path, "/proc/uptime")) return -1;
  init();
  if (!ctl || !ctl->nsteps) return -1;
  struct timespec t; char text[64];
  clock_gettime(CLOCK_BOOTTIME, &t);
  int fd = memfd_create("uptime", MFD_CLOEXEC), n = snprintf(text, sizeof text, "%lld.%02ld %lld.00\n", (long long)t.tv_sec, t.tv_nsec / 10000000, (long long)t.tv_sec);
  if (fd >= 0 && write(fd, text, n) == n) lseek(fd, 0, SEEK_SET);
  return fd;
}
#define UPTIME(path) { int up = uptime_file(path); if (up >= 0) return up; }

EXPORT int open(const char *path, int flags, ...) {
  UPTIME(path)
  REAL(int, open, const char *, int, ...); MODE_ARG SEE(path, WRITES(flags))
  return real_open(gb_path, flags, mode);
}
EXPORT int open64(const char *path, int flags, ...) {
  UPTIME(path)
  REAL(int, open64, const char *, int, ...); MODE_ARG SEE(path, WRITES(flags))
  return real_open64(gb_path, flags, mode);
}
EXPORT int __open_2(const char *path, int flags) { return open(path, flags); }
EXPORT int __open64_2(const char *path, int flags) { return open64(path, flags); }
EXPORT int openat(int fd, const char *path, int flags, ...) {
  UPTIME(path)
  REAL(int, openat, int, const char *, int, ...); MODE_ARG SEE(path, WRITES(flags))
  return real_openat(fd, gb_path, flags, mode);
}
EXPORT int openat64(int fd, const char *path, int flags, ...) {
  UPTIME(path)
  REAL(int, openat64, int, const char *, int, ...); MODE_ARG SEE(path, WRITES(flags))
  return real_openat64(fd, gb_path, flags, mode);
}
EXPORT int __openat_2(int fd, const char *path, int flags) { return openat(fd, path, flags); }
EXPORT int __openat64_2(int fd, const char *path, int flags) { return openat64(fd, path, flags); }
EXPORT int creat(const char *path, mode_t mode) { return open(path, O_CREAT | O_WRONLY | O_TRUNC, mode); }
EXPORT int creat64(const char *path, mode_t mode) { return open64(path, O_CREAT | O_WRONLY | O_TRUNC, mode); }

#define FOPEN(name) \
EXPORT FILE *name(const char *path, const char *mode) { \
  REAL(FILE *, name, const char *, const char *); \
  char buf[PATH_MAX]; int no; const char *p = see(path, buf, strpbrk(mode, "wa+") != NULL, &no); \
  if (no) { errno = no; return NULL; } \
  return real_##name(p, mode); }
FOPEN(fopen) FOPEN(fopen64)

static int64_t ns_of(const struct timespec *t) { return (int64_t)t->tv_sec * NS + t->tv_nsec; }
static void set_ns(struct timespec *t, int64_t at) {
  if (at < 0) at = 0;
  t->tv_sec = (time_t)(at / NS); t->tv_nsec = at % NS;
}
static int64_t wall_seen(int64_t at) {
  uint32_t n = ctl->nsteps > 1024 ? 1024 : ctl->nsteps, i = 0;
  while (i + 1 < n && ctl->steps[i + 1].at <= at) i++;
  return ctl->steps[i].seen + (at - ctl->steps[i].at) * ctl->steps[i].pace;
}
static int64_t wall_true(int64_t seen) {
  const struct step *s = &ctl->steps[(ctl->nsteps > 1024 ? 1024 : ctl->nsteps) - 1];
  return s->at + (seen - s->seen) / s->pace;
}
static void move_time(struct timespec *t) {
  if (ctl && ctl->nsteps) set_ns(t, wall_seen(ns_of(t)));
}
#define MOVE_STAT(st) do { move_time(&(st)->st_atim); move_time(&(st)->st_mtim); move_time(&(st)->st_ctim); } while (0)
static void move_statx(struct statx *st) {
  struct statx_timestamp *all[4] = { &st->stx_atime, &st->stx_btime, &st->stx_ctime, &st->stx_mtime };
  for (int i = 0; i < 4; i++) {
    struct timespec t = { (time_t)all[i]->tv_sec, all[i]->tv_nsec };
    if (!t.tv_sec) continue;
    move_time(&t);
    all[i]->tv_sec = t.tv_sec; all[i]->tv_nsec = (uint32_t)t.tv_nsec;
  }
}

#define STAT1(name, type) \
EXPORT int name(const char *path, struct type *st) { \
  REAL(int, name, const char *, struct type *); SEE(path, 0) \
  int r = real_##name(gb_path, st); if (!r) MOVE_STAT(st); return r; }
STAT1(stat, stat) STAT1(stat64, stat64) STAT1(lstat, stat) STAT1(lstat64, stat64)
#define FSTAT1(name, type) \
EXPORT int name(int fd, struct type *st) { \
  REAL(int, name, int, struct type *); int r = real_##name(fd, st); if (!r) MOVE_STAT(st); return r; }
FSTAT1(fstat, stat) FSTAT1(fstat64, stat64)
#define STATAT(name, type) \
EXPORT int name(int fd, const char *path, struct type *st, int flags) { \
  REAL(int, name, int, const char *, struct type *, int); SEE(path, 0) \
  int r = real_##name(fd, gb_path, st, flags); if (!r) MOVE_STAT(st); return r; }
STATAT(fstatat, stat) STATAT(fstatat64, stat64)
#define XSTAT(name, type) \
EXPORT int name(int ver, const char *path, struct type *st) { \
  REAL(int, name, int, const char *, struct type *); SEE(path, 0) \
  int r = real_##name(ver, gb_path, st); if (!r) MOVE_STAT(st); return r; }
XSTAT(__xstat, stat) XSTAT(__xstat64, stat64) XSTAT(__lxstat, stat) XSTAT(__lxstat64, stat64)
#define FXSTAT(name, type) \
EXPORT int name(int ver, int fd, struct type *st) { \
  REAL(int, name, int, int, struct type *); int r = real_##name(ver, fd, st); if (!r) MOVE_STAT(st); return r; }
FXSTAT(__fxstat, stat) FXSTAT(__fxstat64, stat64)
#define FXSTATAT(name, type) \
EXPORT int name(int ver, int fd, const char *path, struct type *st, int flags) { \
  REAL(int, name, int, int, const char *, struct type *, int); SEE(path, 0) \
  int r = real_##name(ver, fd, gb_path, st, flags); if (!r) MOVE_STAT(st); return r; }
FXSTATAT(__fxstatat, stat) FXSTATAT(__fxstatat64, stat64)
EXPORT int statx(int fd, const char *path, int flags, unsigned mask, struct statx *st) {
  REAL(int, statx, int, const char *, int, unsigned, struct statx *); SEE(path, 0)
  int r = real_statx(fd, gb_path, flags, mask, st); if (!r) move_statx(st); return r;
}

#define ONE(ret, name, w, extra, ...) \
EXPORT ret name(const char *path __VA_ARGS__) { \
  REAL(ret, name, const char * __VA_ARGS__); SEE(path, w) return real_##name extra; }
EXPORT int access(const char *path, int how) {
  REAL(int, access, const char *, int); SEE(path, (how & W_OK) != 0) return real_access(gb_path, how);
}
EXPORT int eaccess(const char *path, int how) {
  REAL(int, eaccess, const char *, int); SEE(path, (how & W_OK) != 0) return real_eaccess(gb_path, how);
}
EXPORT int euidaccess(const char *path, int how) { return eaccess(path, how); }
EXPORT int faccessat(int fd, const char *path, int how, int flags) {
  REAL(int, faccessat, int, const char *, int, int); SEE(path, (how & W_OK) != 0)
  return real_faccessat(fd, gb_path, how, flags);
}
EXPORT DIR *opendir(const char *path) {
  REAL(DIR *, opendir, const char *);
  char buf[PATH_MAX]; int no; return real_opendir(see(path, buf, 0, &no));
}
EXPORT int scandir(const char *path, struct dirent ***out, int (*pick)(const struct dirent *),
                   int (*order)(const struct dirent **, const struct dirent **)) {
  REAL(int, scandir, const char *, struct dirent ***, int (*)(const struct dirent *),
       int (*)(const struct dirent **, const struct dirent **));
  SEE(path, 0) return real_scandir(gb_path, out, pick, order);
}
EXPORT int scandir64(const char *path, struct dirent64 ***out, int (*pick)(const struct dirent64 *),
                     int (*order)(const struct dirent64 **, const struct dirent64 **)) {
  REAL(int, scandir64, const char *, struct dirent64 ***, int (*)(const struct dirent64 *),
       int (*)(const struct dirent64 **, const struct dirent64 **));
  SEE(path, 0) return real_scandir64(gb_path, out, pick, order);
}
static ssize_t link_back(char *out, ssize_t n, size_t room) {
  if (n <= 0 || out[0] != '/' || !nmounts) return n;
  char real[PATH_MAX], seen[PATH_MAX];
  if ((size_t)n >= sizeof real) return n;
  memcpy(real, out, (size_t)n); real[n] = 0;
  if (!back(real, seen, sizeof seen)) return n;
  size_t len = strlen(seen);
  if (len > room) len = room;
  memcpy(out, seen, len);
  return (ssize_t)len;
}
EXPORT ssize_t readlink(const char *path, char *out, size_t room) {
  REAL(ssize_t, readlink, const char *, char *, size_t); SEE(path, 0)
  return link_back(out, real_readlink(gb_path, out, room), room);
}
EXPORT ssize_t readlinkat(int fd, const char *path, char *out, size_t room) {
  REAL(ssize_t, readlinkat, int, const char *, char *, size_t); SEE(path, 0)
  return link_back(out, real_readlinkat(fd, gb_path, out, room), room);
}
EXPORT char *realpath(const char *path, char *out) {
  REAL(char *, realpath, const char *, char *);
  char buf[PATH_MAX], real[PATH_MAX], seen[PATH_MAX]; int no;
  if (!path) { errno = EINVAL; return NULL; }
  if (!real_realpath(see(path, buf, 0, &no), real)) return NULL;
  const char *answer = back(real, seen, sizeof seen) ? seen : real;
  if (!out) return strdup(answer);
  return strcpy(out, answer);
}
EXPORT char *__realpath_chk(const char *path, char *out, size_t room) { (void)room; return realpath(path, out); }
EXPORT char *canonicalize_file_name(const char *path) { return realpath(path, NULL); }
EXPORT char *getcwd(char *out, size_t room) {
  REAL(char *, getcwd, char *, size_t);
  char real[PATH_MAX], seen[PATH_MAX];
  if (!real_getcwd(real, sizeof real)) return NULL;
  init();
  const char *answer = back(real, seen, sizeof seen) ? seen : real;
  size_t need = strlen(answer) + 1;
  if (!out) return strdup(answer);
  if (need > room) { errno = ERANGE; return NULL; }
  return memcpy(out, answer, need);
}
EXPORT char *__getcwd_chk(char *out, size_t room, size_t have) { (void)have; return getcwd(out, room); }
EXPORT char *get_current_dir_name(void) { return getcwd(NULL, 0); }
EXPORT int chdir(const char *path) { REAL(int, chdir, const char *); SEE(path, 0) return real_chdir(gb_path); }
EXPORT int mkdir(const char *path, mode_t mode) { REAL(int, mkdir, const char *, mode_t); SEE(path, 1) return real_mkdir(gb_path, mode); }
EXPORT int mkdirat(int fd, const char *path, mode_t mode) { REAL(int, mkdirat, int, const char *, mode_t); SEE(path, 1) return real_mkdirat(fd, gb_path, mode); }
EXPORT int rmdir(const char *path) { REAL(int, rmdir, const char *); SEE(path, 1) return real_rmdir(gb_path); }
EXPORT int unlink(const char *path) { REAL(int, unlink, const char *); SEE(path, 1) return real_unlink(gb_path); }
EXPORT int unlinkat(int fd, const char *path, int flags) { REAL(int, unlinkat, int, const char *, int); SEE(path, 1) return real_unlinkat(fd, gb_path, flags); }
EXPORT int remove(const char *path) { REAL(int, remove, const char *); SEE(path, 1) return real_remove(gb_path); }
EXPORT int rename(const char *a, const char *b) { REAL(int, rename, const char *, const char *); SEE(a, 1) SEE2(b, 1) return real_rename(gb_path, gb_path2); }
EXPORT int renameat(int x, const char *a, int y, const char *b) { REAL(int, renameat, int, const char *, int, const char *); SEE(a, 1) SEE2(b, 1) return real_renameat(x, gb_path, y, gb_path2); }
EXPORT int renameat2(int x, const char *a, int y, const char *b, unsigned f) { REAL(int, renameat2, int, const char *, int, const char *, unsigned); SEE(a, 1) SEE2(b, 1) return real_renameat2(x, gb_path, y, gb_path2, f); }
EXPORT int link(const char *a, const char *b) { REAL(int, link, const char *, const char *); SEE(a, 0) SEE2(b, 1) return real_link(gb_path, gb_path2); }
EXPORT int linkat(int x, const char *a, int y, const char *b, int f) { REAL(int, linkat, int, const char *, int, const char *, int); SEE(a, 0) SEE2(b, 1) return real_linkat(x, gb_path, y, gb_path2, f); }
EXPORT int symlink(const char *a, const char *b) { REAL(int, symlink, const char *, const char *); SEE(a, 0) SEE2(b, 1) return real_symlink(gb_path, gb_path2); }
EXPORT int symlinkat(const char *a, int y, const char *b) { REAL(int, symlinkat, const char *, int, const char *); SEE(a, 0) SEE2(b, 1) return real_symlinkat(gb_path, y, gb_path2); }
EXPORT int chmod(const char *path, mode_t mode) { REAL(int, chmod, const char *, mode_t); SEE(path, 1) return real_chmod(gb_path, mode); }
EXPORT int fchmodat(int fd, const char *path, mode_t mode, int f) { REAL(int, fchmodat, int, const char *, mode_t, int); SEE(path, 1) return real_fchmodat(fd, gb_path, mode, f); }
EXPORT int chown(const char *path, uid_t u, gid_t g) { REAL(int, chown, const char *, uid_t, gid_t); SEE(path, 1) return real_chown(gb_path, u, g); }
EXPORT int lchown(const char *path, uid_t u, gid_t g) { REAL(int, lchown, const char *, uid_t, gid_t); SEE(path, 1) return real_lchown(gb_path, u, g); }
EXPORT int fchownat(int fd, const char *path, uid_t u, gid_t g, int f) { REAL(int, fchownat, int, const char *, uid_t, gid_t, int); SEE(path, 1) return real_fchownat(fd, gb_path, u, g, f); }
EXPORT int truncate(const char *path, off_t n) { REAL(int, truncate, const char *, off_t); SEE(path, 1) return real_truncate(gb_path, n); }
EXPORT int truncate64(const char *path, off64_t n) { REAL(int, truncate64, const char *, off64_t); SEE(path, 1) return real_truncate64(gb_path, n); }
EXPORT int mkfifo(const char *path, mode_t mode) { REAL(int, mkfifo, const char *, mode_t); SEE(path, 1) return real_mkfifo(gb_path, mode); }
EXPORT int mkfifoat(int fd, const char *path, mode_t mode) { REAL(int, mkfifoat, int, const char *, mode_t); SEE(path, 1) return real_mkfifoat(fd, gb_path, mode); }
EXPORT int mknod(const char *path, mode_t mode, dev_t dev) { REAL(int, mknod, const char *, mode_t, dev_t); SEE(path, 1) return real_mknod(gb_path, mode, dev); }
EXPORT int mknodat(int fd, const char *path, mode_t mode, dev_t dev) { REAL(int, mknodat, int, const char *, mode_t, dev_t); SEE(path, 1) return real_mknodat(fd, gb_path, mode, dev); }
EXPORT int statfs(const char *path, struct statfs *st) { REAL(int, statfs, const char *, struct statfs *); SEE(path, 0) return real_statfs(gb_path, st); }
EXPORT int statfs64(const char *path, struct statfs64 *st) { REAL(int, statfs64, const char *, struct statfs64 *); SEE(path, 0) return real_statfs64(gb_path, st); }
EXPORT int statvfs(const char *path, struct statvfs *st) { REAL(int, statvfs, const char *, struct statvfs *); SEE(path, 0) return real_statvfs(gb_path, st); }
EXPORT int statvfs64(const char *path, struct statvfs64 *st) { REAL(int, statvfs64, const char *, struct statvfs64 *); SEE(path, 0) return real_statvfs64(gb_path, st); }
EXPORT ssize_t getxattr(const char *path, const char *n, void *v, size_t s) { REAL(ssize_t, getxattr, const char *, const char *, void *, size_t); SEE(path, 0) return real_getxattr(gb_path, n, v, s); }
EXPORT ssize_t lgetxattr(const char *path, const char *n, void *v, size_t s) { REAL(ssize_t, lgetxattr, const char *, const char *, void *, size_t); SEE(path, 0) return real_lgetxattr(gb_path, n, v, s); }
EXPORT ssize_t llistxattr(const char *path, char *v, size_t s) { REAL(ssize_t, llistxattr, const char *, char *, size_t); SEE(path, 0) return real_llistxattr(gb_path, v, s); }
EXPORT ssize_t listxattr(const char *path, char *v, size_t s) { REAL(ssize_t, listxattr, const char *, char *, size_t); SEE(path, 0) return real_listxattr(gb_path, v, s); }
EXPORT int inotify_add_watch(int fd, const char *path, uint32_t mask) { REAL(int, inotify_add_watch, int, const char *, uint32_t); SEE(path, 0) return real_inotify_add_watch(fd, gb_path, mask); }
EXPORT void *dlopen(const char *path, int flags) {
  REAL(void *, dlopen, const char *, int);
  char buf[PATH_MAX]; int no; return real_dlopen(see(path, buf, 0, &no), flags);
}
#define TEMP(name, ret, bad, params, args) \
EXPORT ret name params { \
  REAL(ret, name, char * TEMP_##name); \
  char buf[PATH_MAX]; int no; const char *p = see(text, buf, 1, &no); \
  if (no) { errno = no; return bad; } \
  if (p == text) return real_##name args; \
  char copy[PATH_MAX]; strcpy(copy, p); char *orig = text; text = copy; \
  ret r = real_##name args; \
  size_t a = strlen(orig), b = strlen(copy); \
  for (size_t i = 1; i <= a && i <= b && orig[a - i] != '/'; i++) orig[a - i] = copy[b - i]; \
  text = orig; return r; }
#define TEMP_mkstemp
#define TEMP_mkstemp64
#define TEMP_mkostemp , int
#define TEMP_mkostemp64 , int
#define TEMP_mkstemps , int
TEMP(mkstemp, int, -1, (char *text), (text))
TEMP(mkstemp64, int, -1, (char *text), (text))
TEMP(mkostemp, int, -1, (char *text, int f), (text, f))
TEMP(mkostemp64, int, -1, (char *text, int f), (text, f))
TEMP(mkstemps, int, -1, (char *text, int n), (text, n))
EXPORT char *mkdtemp(char *text) {
  REAL(char *, mkdtemp, char *);
  char buf[PATH_MAX]; int no; const char *p = see(text, buf, 1, &no);
  if (no) { errno = no; return NULL; }
  if (p == text) return real_mkdtemp(text);
  if (!real_mkdtemp(buf)) return NULL;
  size_t a = strlen(text), b = strlen(buf);
  for (size_t i = 1; i <= a && i <= b && text[a - i] != '/'; i++) text[a - i] = buf[b - i];
  return text;
}

// ---------------------------------------------------------------- clock

static int mono_clock(clockid_t id) { return id == CLOCK_MONOTONIC || id == CLOCK_MONOTONIC_RAW || id == CLOCK_MONOTONIC_COARSE || id == CLOCK_BOOTTIME; }
static int wall_clock(clockid_t id) { return id == CLOCK_REALTIME || id == CLOCK_REALTIME_COARSE || id == CLOCK_TAI; }
EXPORT int clock_gettime(clockid_t id, struct timespec *t) {
  REAL(int, clock_gettime, clockid_t, struct timespec *);
  init();
  int r = real_clock_gettime(id, t);
  if (r || !ctl || !ctl->nsteps) return r;
  if (wall_clock(id)) set_ns(t, wall_seen(ns_of(t)));
  else if (mono_clock(id)) set_ns(t, ctl->mono_seen + (ns_of(t) - ctl->mono_at) * ctl->pace);
  return r;
}
EXPORT int gettimeofday(struct timeval *restrict tv, void *restrict tz) {
  struct timespec t;
  if (tz) memset(tz, 0, sizeof(struct timezone));
  int r = clock_gettime(CLOCK_REALTIME, &t);
  tv->tv_sec = t.tv_sec; tv->tv_usec = t.tv_nsec / 1000;
  return r;
}
EXPORT time_t time(time_t *out) {
  struct timespec t; clock_gettime(CLOCK_REALTIME, &t);
  if (out) *out = t.tv_sec;
  return t.tv_sec;
}
// An absolute time was built from the moved clock. The system wants its own.
static const struct timespec *unmove(const struct timespec *t, struct timespec *buf, int known, clockid_t id) {
  if (!t || !ctl || !ctl->nsteps) return t;
  int64_t at = ns_of(t);
  int wall = known ? wall_clock(id) : t->tv_sec > 1000000000;
  set_ns(buf, wall ? wall_true(at) : ctl->mono_at + (at - ctl->mono_seen) / ctl->pace);
  return buf;
}
static const struct timespec *shorter(const struct timespec *t, struct timespec *buf) {
  if (!t || !ctl || ctl->pace <= 1) return t;
  int64_t n = ns_of(t);
  set_ns(buf, n ? (n + ctl->pace - 1) / ctl->pace : 0);
  return buf;
}
static int fewer(int ms) { init(); return ms <= 0 || !ctl || ctl->pace <= 1 ? ms : (int)((ms + ctl->pace - 1) / ctl->pace); }
EXPORT int epoll_wait(int fd, struct epoll_event *e, int n, int ms) {
  REAL(int, epoll_wait, int, struct epoll_event *, int, int); return real_epoll_wait(fd, e, n, fewer(ms));
}
EXPORT int epoll_pwait(int fd, struct epoll_event *e, int n, int ms, const sigset_t *m) {
  REAL(int, epoll_pwait, int, struct epoll_event *, int, int, const sigset_t *); return real_epoll_pwait(fd, e, n, fewer(ms), m);
}
EXPORT int epoll_pwait2(int fd, struct epoll_event *e, int n, const struct timespec *t, const sigset_t *m) {
  REAL(int, epoll_pwait2, int, struct epoll_event *, int, const struct timespec *, const sigset_t *);
  struct timespec b; return real_epoll_pwait2(fd, e, n, shorter(t, &b), m);
}
EXPORT int poll(struct pollfd *f, nfds_t n, int ms) { REAL(int, poll, struct pollfd *, nfds_t, int); return real_poll(f, n, fewer(ms)); }
EXPORT int ppoll(struct pollfd *f, nfds_t n, const struct timespec *t, const sigset_t *m) {
  REAL(int, ppoll, struct pollfd *, nfds_t, const struct timespec *, const sigset_t *);
  struct timespec b; return real_ppoll(f, n, shorter(t, &b), m);
}
EXPORT int select(int n, fd_set *r, fd_set *w, fd_set *e, struct timeval *t) {
  REAL(int, select, int, fd_set *, fd_set *, fd_set *, struct timeval *);
  init();
  if (t && ctl && ctl->pace > 1) { int64_t us = ((int64_t)t->tv_sec * 1000000 + t->tv_usec + ctl->pace - 1) / ctl->pace; t->tv_sec = us / 1000000; t->tv_usec = us % 1000000; }
  return real_select(n, r, w, e, t);
}
EXPORT int nanosleep(const struct timespec *t, struct timespec *left) {
  REAL(int, nanosleep, const struct timespec *, struct timespec *); init();
  struct timespec b; return real_nanosleep(shorter(t, &b), left);
}
EXPORT int usleep(useconds_t us) { struct timespec t = { us / 1000000, (long)(us % 1000000) * 1000 }; return nanosleep(&t, NULL); }
EXPORT unsigned sleep(unsigned s) { struct timespec t = { s, 0 }; nanosleep(&t, NULL); return 0; }
EXPORT int pthread_cond_timedwait(pthread_cond_t *c, pthread_mutex_t *m, const struct timespec *t) {
  REAL(int, pthread_cond_timedwait, pthread_cond_t *, pthread_mutex_t *, const struct timespec *);
  struct timespec b; return real_pthread_cond_timedwait(c, m, unmove(t, &b, 0, 0));
}
EXPORT int pthread_cond_clockwait(pthread_cond_t *c, pthread_mutex_t *m, clockid_t id, const struct timespec *t) {
  REAL(int, pthread_cond_clockwait, pthread_cond_t *, pthread_mutex_t *, clockid_t, const struct timespec *);
  struct timespec b; return real_pthread_cond_clockwait(c, m, id, unmove(t, &b, 1, id));
}
EXPORT int pthread_mutex_timedlock(pthread_mutex_t *m, const struct timespec *t) {
  REAL(int, pthread_mutex_timedlock, pthread_mutex_t *, const struct timespec *);
  struct timespec b; return real_pthread_mutex_timedlock(m, unmove(t, &b, 1, CLOCK_REALTIME));
}
EXPORT int sem_timedwait(sem_t *s, const struct timespec *t) {
  REAL(int, sem_timedwait, sem_t *, const struct timespec *);
  struct timespec b; return real_sem_timedwait(s, unmove(t, &b, 1, CLOCK_REALTIME));
}
EXPORT int sem_clockwait(sem_t *s, clockid_t id, const struct timespec *t) {
  REAL(int, sem_clockwait, sem_t *, clockid_t, const struct timespec *);
  struct timespec b; return real_sem_clockwait(s, id, unmove(t, &b, 1, id));
}
EXPORT int clock_nanosleep(clockid_t id, int flags, const struct timespec *t, struct timespec *left) {
  REAL(int, clock_nanosleep, clockid_t, int, const struct timespec *, struct timespec *);
  struct timespec b; return real_clock_nanosleep(id, flags, flags & TIMER_ABSTIME ? unmove(t, &b, 1, id) : shorter(t, &b), left);
}
EXPORT int utimensat(int fd, const char *path, const struct timespec t[2], int flags) {
  REAL(int, utimensat, int, const char *, const struct timespec *, int); SEE(path, 1)
  struct timespec b[2];
  if (t) for (int i = 0; i < 2; i++) { b[i] = t[i]; if (t[i].tv_nsec != UTIME_NOW && t[i].tv_nsec != UTIME_OMIT) if (ctl && ctl->nsteps) set_ns(&b[i], wall_true(ns_of(&t[i]))); }
  return real_utimensat(fd, gb_path, t ? b : NULL, flags);
}
EXPORT int futimens(int fd, const struct timespec t[2]) {
  REAL(int, futimens, int, const struct timespec *);
  struct timespec b[2];
  if (t) for (int i = 0; i < 2; i++) { b[i] = t[i]; if (t[i].tv_nsec != UTIME_NOW && t[i].tv_nsec != UTIME_OMIT) if (ctl && ctl->nsteps) set_ns(&b[i], wall_true(ns_of(&t[i]))); }
  return real_futimens(fd, t ? b : NULL);
}

// ---------------------------------------------------------------- network

static int loopback(const struct sockaddr *a) {
  if (a->sa_family == AF_INET) return (ntohl(((const struct sockaddr_in *)a)->sin_addr.s_addr) >> 24) == 127;
  if (a->sa_family == AF_INET6) return IN6_IS_ADDR_LOOPBACK(&((const struct sockaddr_in6 *)a)->sin6_addr);
  return 0;
}
static const struct sockaddr *unix_path(const struct sockaddr *a, socklen_t *len, struct sockaddr_un *buf, int write_, int *no) {
  const struct sockaddr_un *u = (const struct sockaddr_un *)a;
  *no = 0;
  if (*len <= offsetof(struct sockaddr_un, sun_path) || !u->sun_path[0]) return a;
  char path[PATH_MAX], out[PATH_MAX];
  size_t n = *len - offsetof(struct sockaddr_un, sun_path);
  memcpy(path, u->sun_path, n); path[n] = 0;
  const char *p = see(path, out, write_, no);
  if (*no || p == path) return a;
  memset(buf, 0, sizeof *buf);
  buf->sun_family = AF_UNIX;
  if (strlen(p) >= sizeof buf->sun_path) {
    char dir[PATH_MAX]; strcpy(dir, p);
    char *slash = strrchr(dir, '/'); *slash = 0;
    int fd = open_true(dir, O_PATH);
    if (fd < 0) { *no = ENOENT; return a; }
    snprintf(buf->sun_path, sizeof buf->sun_path, "/proc/self/fd/%d/%s", fd, slash + 1);
  } else strcpy(buf->sun_path, p);
  *len = (socklen_t)(offsetof(struct sockaddr_un, sun_path) + strlen(buf->sun_path) + 1);
  return (const struct sockaddr *)buf;
}
EXPORT int connect(int fd, const struct sockaddr *a, socklen_t len) {
  REAL(int, connect, int, const struct sockaddr *, socklen_t);
  init();
  if (!a || !ctl) return real_connect(fd, a, len);
  if (a->sa_family == AF_UNIX) {
    struct sockaddr_un buf; int no;
    const struct sockaddr *to = unix_path(a, &len, &buf, 0, &no);
    if (no) { errno = no; return -1; }
    return real_connect(fd, to, len);
  }
  if (a->sa_family != AF_INET && a->sa_family != AF_INET6) return real_connect(fd, a, len);
  if (loopback(a)) return real_connect(fd, a, len);
  if (!nonet && ctl->net && a->sa_family == AF_INET) {
    const struct sockaddr_in *in = (const struct sockaddr_in *)a;
    for (uint32_t i = 0; i < ctl->nhosts && i < 32; i++) if (ctl->hosts[i].ip == in->sin_addr.s_addr && ntohs(in->sin_port) == 443) {
      struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons((uint16_t)ctl->port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
      return real_connect(fd, (const struct sockaddr *)&to, sizeof to);
    }
  }
  errno = ENETUNREACH;
  return -1;
}
EXPORT int bind(int fd, const struct sockaddr *a, socklen_t len) {
  REAL(int, bind, int, const struct sockaddr *, socklen_t);
  if (a && a->sa_family == AF_UNIX) {
    struct sockaddr_un buf; int no;
    const struct sockaddr *to = unix_path(a, &len, &buf, 1, &no);
    if (no) { errno = no; return -1; }
    return real_bind(fd, to, len);
  }
  return real_bind(fd, a, len);
}
EXPORT ssize_t sendto(int fd, const void *b, size_t n, int f, const struct sockaddr *a, socklen_t len) {
  REAL(ssize_t, sendto, int, const void *, size_t, int, const struct sockaddr *, socklen_t);
  if (a && ctl && (a->sa_family == AF_INET || a->sa_family == AF_INET6) && !loopback(a)) { errno = ENETUNREACH; return -1; }
  return real_sendto(fd, b, n, f, a, len);
}
EXPORT int getaddrinfo(const char *node, const char *service, const struct addrinfo *hints, struct addrinfo **out) {
  REAL(int, getaddrinfo, const char *, const char *, const struct addrinfo *, struct addrinfo **);
  init();
  unsigned char raw[16];
  if (!ctl || !node || !strcasecmp(node, "localhost") || inet_pton(AF_INET, node, raw) == 1 || inet_pton(AF_INET6, node, raw) == 1)
    return real_getaddrinfo(node, service, hints, out);
  if (nonet || !ctl->net) return EAI_AGAIN;
  for (uint32_t i = 0; i < ctl->nhosts && i < 32; i++) {
    if (strcasecmp(ctl->hosts[i].name, node)) continue;
    char ip[INET_ADDRSTRLEN];
    inet_ntop(AF_INET, &ctl->hosts[i].ip, ip, sizeof ip);
    struct addrinfo h = hints ? *hints : (struct addrinfo){ 0 };
    if (h.ai_family == AF_INET6) return EAI_NONAME;
    h.ai_flags = (h.ai_flags & ~(AI_ADDRCONFIG | AI_V4MAPPED | AI_CANONNAME)) | AI_NUMERICHOST;
    return real_getaddrinfo(ip, service, &h, out);
  }
  return EAI_NONAME;
}
EXPORT int getifaddrs(struct ifaddrs **out) {
  REAL(int, getifaddrs, struct ifaddrs **);
  int r = real_getifaddrs(out);
  init();
  if (r || !nonet) return r;
  for (struct ifaddrs *at = *out; at; ) {
    struct ifaddrs *next = at->ifa_next;
    while (next && strcmp(next->ifa_name, "lo")) next = next->ifa_next;
    at->ifa_next = next; at = next;
  }
  return r;
}

// Node reads its extra certificates once, at the start. The bench's own certificate goes in there,
// and the program's environment stays as it was.
EXPORT char *getenv(const char *name) {
  static char *(*real_getenv)(const char *);
  static int asked;
  if (!real_getenv) real_getenv = (char *(*)(const char *))dlsym(RTLD_NEXT, "getenv");
  if (ca_path && !asked && !strcmp(name, "NODE_EXTRA_CA_CERTS")) { asked = 1; return ca_path; }
  if (ca_path && !strcmp(name, "CURL_CA_BUNDLE")) return ca_path;
  return real_getenv(name);
}

// ---------------------------------------------------------------- person and machine

static struct passwd *box(struct passwd *p, char *buf, size_t room) {
  size_t need = strlen(ctl->user) + strlen(ctl->home) + 32;
  if (room < need) return NULL;
  p->pw_uid = getuid(); p->pw_gid = getgid();
  p->pw_name = strcpy(buf, ctl->user); buf += strlen(buf) + 1;
  p->pw_gecos = strcpy(buf, ""); buf += 1;
  p->pw_passwd = strcpy(buf, "x"); buf += 2;
  p->pw_dir = strcpy(buf, ctl->home); buf += strlen(buf) + 1;
  p->pw_shell = strcpy(buf, "/bin/bash");
  return p;
}
static struct passwd kept; static char kept_text[512];
EXPORT struct passwd *getpwuid(uid_t u) {
  REAL(struct passwd *, getpwuid, uid_t); init();
  return ctl && u == getuid() ? box(&kept, kept_text, sizeof kept_text) : real_getpwuid(u);
}
EXPORT struct passwd *getpwnam(const char *n) {
  REAL(struct passwd *, getpwnam, const char *); init();
  return ctl && !strcmp(n, ctl->user) ? box(&kept, kept_text, sizeof kept_text) : real_getpwnam(n);
}
EXPORT int getpwuid_r(uid_t u, struct passwd *p, char *buf, size_t room, struct passwd **out) {
  REAL(int, getpwuid_r, uid_t, struct passwd *, char *, size_t, struct passwd **); init();
  if (!ctl || u != getuid()) return real_getpwuid_r(u, p, buf, room, out);
  *out = box(p, buf, room);
  return *out ? 0 : ERANGE;
}
EXPORT int getpwnam_r(const char *n, struct passwd *p, char *buf, size_t room, struct passwd **out) {
  REAL(int, getpwnam_r, const char *, struct passwd *, char *, size_t, struct passwd **); init();
  if (!ctl || strcmp(n, ctl->user)) return real_getpwnam_r(n, p, buf, room, out);
  *out = box(p, buf, room);
  return *out ? 0 : ERANGE;
}
EXPORT int gethostname(char *out, size_t room) {
  REAL(int, gethostname, char *, size_t); init();
  if (!ctl || !ctl->hostname[0]) return real_gethostname(out, room);
  snprintf(out, room, "%s", ctl->hostname);
  return 0;
}
EXPORT int uname(struct utsname *u) {
  REAL(int, uname, struct utsname *); init();
  int r = real_uname(u);
  if (!r && ctl && ctl->hostname[0]) snprintf(u->nodename, sizeof u->nodename, "%s", ctl->hostname);
  return r;
}

// ---------------------------------------------------------------- programs

extern char **environ;
static char **with_bench(char *const env[]) {
  size_t n = 0, k = 0;
  const char *map = map_path;
  while (env && env[n]) if (!strcmp(env[n++], "GB_OFF=1")) return (char **)env;
  char **out = calloc(n + 7, sizeof *out);
  for (size_t i = 0; i < n; i++) {
    // The bubblewrap stand-in names the view its program shall have.
    if (!strncmp(env[i], "GB_NEXT=", 8)) map = env[i] + 8;
    else if (strncmp(env[i], "GB_", 3) && strncmp(env[i], "LD_PRELOAD=", 11)) out[k++] = env[i];
  }
  if (so_path) {
    char *text;
    if (asprintf(&text, "LD_PRELOAD=%s", so_path) > 0) out[k++] = text;
    if (asprintf(&text, "GB_SO=%s", so_path) > 0) out[k++] = text;
    if (asprintf(&text, "GB_CTL=%s", ctl_path) > 0) out[k++] = text;
    if (asprintf(&text, "GB_MAP=%s", map) > 0) out[k++] = text;
    if (ctl && ca_path && ca_path != ctl->ca && asprintf(&text, "GB_CA=%s", ca_path) > 0) out[k++] = text;
  }
  return out;
}
struct plan { char file[PATH_MAX]; char **argv; };
// The system would hand a script's true path to its shell. Do that step here with the path the program knows.
static int plan_for(const char *seen, char *const argv[], struct plan *out, int depth) {
  char buf[PATH_MAX]; int no;
  const char *real = see(seen, buf, 0, &no);
  int fd = open_true(real, O_RDONLY);
  if (fd < 0) return errno == EACCES && !faccessat(AT_FDCWD, seen, X_OK, 0) ? (snprintf(out->file, sizeof out->file, "%s", real), out->argv = (char **)argv, 0) : -1;
  struct stat st;
  REAL(int, fstat, int, struct stat *);
  if (!real_fstat || real_fstat(fd, &st) || !S_ISREG(st.st_mode) || !(st.st_mode & 0111)) { close(fd); errno = EACCES; return -1; }
  char head[256]; ssize_t n = read(fd, head, sizeof head - 1);
  close(fd);
  if (n > 2 && head[0] == '#' && head[1] == '!' && depth < 4) {
    head[n] = 0;
    char *end = strchr(head, '\n'); if (end) *end = 0;
    char *cmd = head + 2; while (*cmd == ' ') cmd++;
    char *arg = cmd; while (*arg && *arg != ' ') arg++;
    if (*arg) { *arg++ = 0; while (*arg == ' ') arg++; size_t l = strlen(arg); while (l && arg[l - 1] == ' ') arg[--l] = 0; }
    size_t argc = 0; while (argv[argc]) argc++;
    char **next = calloc(argc + 4, sizeof *next); size_t k = 0;
    next[k++] = strdup(cmd);
    if (*arg) next[k++] = strdup(arg);
    next[k++] = strdup(seen);
    for (size_t i = 1; i < argc; i++) next[k++] = argv[i];
    return plan_for(next[0], next, out, depth + 1);
  }
  snprintf(out->file, sizeof out->file, "%s", real);
  out->argv = (char **)argv;
  return 0;
}
static int find(const char *file, char *const argv[], struct plan *out, int search) {
  init();
  if (!file || !*file) { errno = ENOENT; return -1; }
  if (!search || strchr(file, '/')) return plan_for(file, argv, out, 0);
  const char *path = getenv("PATH");
  if (!path) path = "/bin:/usr/bin";
  int denied = 0;
  while (*path) {
    const char *e = strchrnul(path, ':');
    char seen[PATH_MAX];
    if (e == path) snprintf(seen, sizeof seen, "%s", file);
    else snprintf(seen, sizeof seen, "%.*s/%s", (int)(e - path), path, file);
    if (!plan_for(seen, argv, out, 0)) return 0;
    if (errno == EACCES) denied = 1;
    path = *e ? e + 1 : e;
  }
  errno = denied ? EACCES : ENOENT;
  return -1;
}
static int go(const char *file, char *const argv[], char *const env[], int search) {
  REAL(int, execve, const char *, char *const *, char *const *);
  init();
  if (!so_path) {
    REAL(int, execvpe, const char *, char *const *, char *const *);
    return search ? real_execvpe(file, argv, env) : real_execve(file, argv, env);
  }
  struct plan p;
  if (find(file, argv, &p, search)) return -1;
  return real_execve(p.file, p.argv, with_bench(env));
}
EXPORT int execve(const char *f, char *const a[], char *const e[]) { return go(f, a, e, 0); }
EXPORT int execv(const char *f, char *const a[]) { return go(f, a, environ, 0); }
EXPORT int execvp(const char *f, char *const a[]) { return go(f, a, environ, 1); }
EXPORT int execvpe(const char *f, char *const a[], char *const e[]) { return go(f, a, e, 1); }
#define LIST(last) \
  va_list ap; size_t n = 1; va_start(ap, arg); while (va_arg(ap, char *)) n++; \
  va_end(ap); char *a[n + 1]; a[0] = (char *)arg; va_start(ap, arg); for (size_t i = 1; i <= n; i++) a[i] = va_arg(ap, char *); last va_end(ap);
EXPORT int execl(const char *f, const char *arg, ...) { LIST() return go(f, a, environ, 0); }
EXPORT int execlp(const char *f, const char *arg, ...) { LIST() return go(f, a, environ, 1); }
EXPORT int execle(const char *f, const char *arg, ...) { LIST(char *const *e = va_arg(ap, char *const *);) return go(f, a, e, 0); }
static int spawn(pid_t *pid, const char *f, const posix_spawn_file_actions_t *x, const posix_spawnattr_t *y, char *const a[], char *const e[], int search) {
  REAL(int, posix_spawn, pid_t *, const char *, const posix_spawn_file_actions_t *, const posix_spawnattr_t *, char *const *, char *const *);
  init();
  if (!so_path) {
    REAL(int, posix_spawnp, pid_t *, const char *, const posix_spawn_file_actions_t *, const posix_spawnattr_t *, char *const *, char *const *);
    return search ? real_posix_spawnp(pid, f, x, y, a, e) : real_posix_spawn(pid, f, x, y, a, e);
  }
  struct plan p;
  if (find(f, a, &p, search)) return errno;
  return real_posix_spawn(pid, p.file, x, y, p.argv, with_bench(e ? e : environ));
}
EXPORT int posix_spawn(pid_t *pid, const char *f, const posix_spawn_file_actions_t *x, const posix_spawnattr_t *y, char *const a[], char *const e[]) { return spawn(pid, f, x, y, a, e, 0); }
EXPORT int posix_spawnp(pid_t *pid, const char *f, const posix_spawn_file_actions_t *x, const posix_spawnattr_t *y, char *const a[], char *const e[]) { return spawn(pid, f, x, y, a, e, 1); }

// Node asks for file facts by number, not by name.
EXPORT long syscall(long number, ...) {
  static long (*real_syscall)(long, ...);
  if (!real_syscall) real_syscall = (long (*)(long, ...))dlsym(RTLD_NEXT, "syscall");
  va_list ap; va_start(ap, number);
  long a = va_arg(ap, long), b = va_arg(ap, long), c = va_arg(ap, long), d = va_arg(ap, long), e = va_arg(ap, long), f = va_arg(ap, long);
  va_end(ap);
  if (ready && nmounts) {
    if (number == SYS_statx) return statx((int)a, (const char *)b, (int)c, (unsigned)d, (struct statx *)e);
    if (number == SYS_openat) { SEE((const char *)b, WRITES((int)c)) return real_syscall(number, a, gb_path, c, d); }
    if (number == SYS_renameat2) return renameat2((int)a, (const char *)b, (int)c, (const char *)d, (unsigned)e);
    if (number == SYS_clock_gettime) return clock_gettime((clockid_t)a, (struct timespec *)b);
  }
  return real_syscall(number, a, b, c, d, e, f);
}
