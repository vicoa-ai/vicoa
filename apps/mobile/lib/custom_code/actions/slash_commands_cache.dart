// Automatic FlutterFlow imports
import 'index.dart';
import 'package:flutter/material.dart';
// Begin custom action code
// DO NOT REMOVE OR MODIFY THE CODE ABOVE!

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

import '/constants/slash_commands.dart';

/// Cache for the slash-commands lists, one per `SlashCommandScope.key` (an
/// agent on a machine in a folder).
///
/// Two layers:
///   * **Memory** — populated on first read/write within a session; subsequent
///     chat opens for the same scope skip even the async hop and avoid the
///     SlashCommand object-build loop entirely.
///   * **Disk** — TSV file (one command per line) persisted across sessions.
///     Reading + splitting runs in a background isolate so a large
///     custom-command list (~600+ entries) doesn't stutter the chat scroll on
///     the first open after an app restart.
///
/// Only the API-fetched *custom* commands are cached — defaults live in code
/// (`getDefaultCommands`) and are merged in by the caller.
class SlashCommandsCache {
  SlashCommandsCache._();
  static final SlashCommandsCache instance = SlashCommandsCache._();

  final Map<String, List<SlashCommand>> _memCache = {};

  Future<Directory> _cacheDir() async {
    final base = await getApplicationCacheDirectory();
    final dir = Directory('${base.path}/slash_commands');
    if (!await dir.exists()) {
      await dir.create(recursive: true);
    }
    return dir;
  }

  // Hashed: a scope holds a folder path, which can outgrow a file name.
  String _fileNameFor(String scope) => sha256.convert(utf8.encode(scope)).toString();

  Future<File> _fileFor(String scope) async {
    final dir = await _cacheDir();
    return File('${dir.path}/${_fileNameFor(scope)}.tsv');
  }

  /// Sidecar holding the daemon's `scan-commands` index hash for [scope].
  /// A match lets the daemon reply `unchanged` instead of resending the list.
  Future<File> _hashFileFor(String scope) async {
    final dir = await _cacheDir();
    return File('${dir.path}/${_fileNameFor(scope)}.hash');
  }

  /// The `known_hash` to send with the next `scan-commands`, or null if unknown.
  Future<String?> readHash(String scope) async {
    try {
      final file = await _hashFileFor(scope);
      if (!await file.exists()) return null;
      final hash = (await file.readAsString()).trim();
      return hash.isEmpty ? null : hash;
    } catch (e) {
      debugPrint('SlashCommandsCache.readHash failed: $e');
      return null;
    }
  }

  /// Synchronous memory lookup — used to short-circuit a full async cache
  /// read when the scope has already been resolved this session.
  List<SlashCommand>? readFromMemory(String scope) => _memCache[scope];

  /// Whether a cache entry exists (memory or disk).
  Future<bool> exists(String scope) async {
    if (_memCache.containsKey(scope)) return true;
    try {
      final file = await _fileFor(scope);
      return await file.exists();
    } catch (_) {
      return false;
    }
  }

  /// Returns the cached custom-command list (commands + skills), or `null` if
  /// there is no entry. This is what the `/` menu reads.
  Future<List<SlashCommand>?> read(String scope) async {
    final mem = _memCache[scope];
    if (mem != null) return mem;
    try {
      final file = await _fileFor(scope);
      if (!await file.exists()) return null;
      final body = await file.readAsString();
      final parsed = await compute(_parseTsv, body);
      return _memCache[scope] ??= parsed;
    } catch (e) {
      debugPrint('SlashCommandsCache.read failed: $e');
      return null;
    }
  }

  /// Cached plain commands only (kind == 'command'). Split accessor over the
  /// same kind-tagged store as [readSkills].
  Future<List<SlashCommand>?> readCommands(String scope) async {
    final all = await read(scope);
    return all?.where((c) => !c.isSkill).toList();
  }

  /// Cached skills only (kind == 'skill'). Lets a future Skills tab read the
  /// installed skills without the command list.
  Future<List<SlashCommand>?> readSkills(String scope) async {
    final all = await read(scope);
    return all?.where((c) => c.isSkill).toList();
  }

  /// Synchronous skills lookup from memory, or `null` if not loaded this
  /// session. The Skills-tab counterpart of [readFromMemory].
  List<SlashCommand>? readSkillsFromMemory(String scope) =>
      _memCache[scope]?.where((c) => c.isSkill).toList();

  Future<void> write(String scope, List<SlashCommand> commands,
      {String? hash}) async {
    _memCache[scope] = commands;
    try {
      final file = await _fileFor(scope);
      // Columns: command \t description \t kind \t insert.
      final body = commands.map((c) {
        final desc = c.description.replaceAll('\n', ' ').replaceAll('\t', ' ');
        final insert = (c.insert ?? '').replaceAll('\n', ' ').replaceAll('\t', ' ');
        return '${c.command}\t$desc\t${c.kind}\t$insert';
      }).join('\n');
      await file.writeAsString(body);
      // Keep the hash sidecar in lockstep with the list it describes: only an
      // RPC fetch carries a hash. A REST/DB write clears it so a later
      // `scan-commands` can't wrongly match a stale daemon hash and reply
      // `unchanged` against a list that didn't come from that daemon.
      final hashFile = await _hashFileFor(scope);
      if (hash != null && hash.isNotEmpty) {
        await hashFile.writeAsString(hash);
      } else if (await hashFile.exists()) {
        await hashFile.delete();
      }
    } catch (e) {
      debugPrint('SlashCommandsCache.write failed: $e');
    }
  }

  @visibleForTesting
  void forgetMemory() => _memCache.clear();

  /// Clears memory cache and deletes every on-disk entry. Call on debug reset
  /// so the next chat open re-fetches from the backend.
  Future<void> clearAll() async {
    _memCache.clear();
    try {
      final dir = await _cacheDir();
      await for (final entity in dir.list()) {
        if (entity is File) await entity.delete();
      }
    } catch (e) {
      debugPrint('SlashCommandsCache.clearAll failed: $e');
    }
  }
}

/// Top-level so it can be invoked through [compute].
List<SlashCommand> _parseTsv(String body) {
  if (body.isEmpty) return const [];
  final lines = body.split('\n');
  final result = <SlashCommand>[];
  for (final line in lines) {
    if (line.isEmpty) continue;
    final parts = line.split('\t');
    final command = parts.isNotEmpty ? parts[0] : '';
    if (command.isEmpty) continue;
    final description = parts.length > 1 ? parts[1] : '';
    final kind = parts.length > 2 && parts[2] == 'skill' ? 'skill' : 'command';
    final insert = parts.length > 3 && parts[3].isNotEmpty ? parts[3] : null;
    result.add(SlashCommand(
      command: command,
      description: description,
      source: 'custom',
      kind: kind,
      insert: insert,
    ));
  }
  return result;
}
