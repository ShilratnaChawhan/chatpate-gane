import {
  Component,
  ElementRef,
  ViewChild,
  OnDestroy
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

import {
  MUSIC_LIBRARY,
  Song
} from './music-library.generated';

// Song plus the extra info parsed from the file name.
type PlayerSong = Song & {
  movie: string;
  searchText: string;
};

@Component({
  selector: 'app-music-player',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule
  ],
  templateUrl: './music-player.component.html',
  styleUrls: ['./music-player.component.css']
})
export class MusicPlayerComponent implements OnDestroy {

  @ViewChild('audioPlayer')
  audioPlayer!: ElementRef<HTMLAudioElement>;

  // =====================================
  // MUSIC LIBRARY
  // =====================================

  // Title, artist and movie are parsed from the raw title / file name
  // (e.g. "(320 Kbps)Zingaat with English Subtitles | Sairat | Rinku Rajguru | Ajay Atul").
  songs: PlayerSong[] = MUSIC_LIBRARY.map(song => {

    const info = MusicPlayerComponent.parseSongInfo(
      song.title,
      song.artist,
      song.url
    );

    return {
      ...song,
      title: info.title,
      artist: info.artist,
      movie: info.movie,
      searchText: `${info.title} ${info.artist} ${info.movie}`.toLowerCase()
    };

  });

  filteredSongs: PlayerSong[] = [...this.songs];

  currentSong: PlayerSong | null = null;

  // =====================================
  // PLAYER STATES
  // =====================================

  isPlaying = false;

  isShuffle = false;

  repeatMode: 'off' | 'all' | 'one' = 'off';

  searchText = '';

  currentTime = 0;

  duration = 0;

  volume = 0.8;

  // =====================================
  // AUDIO QUALITY ENHANCEMENT (WEB AUDIO)
  // =====================================

  private audioContext: AudioContext | null = null;
  private audioSource: MediaElementAudioSourceNode | null = null;
  private bassFilter: BiquadFilterNode | null = null;
  private clarityFilter: BiquadFilterNode | null = null;
  private trebleFilter: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private audioEnhancementInitialized = false;
  errorMessage = '';

  autoplayBlocked = false;

  // =====================================
  // SKIP INTRO SETTINGS
  // =====================================

  // 0 = Off
  // 5, 10, 15, 20, 30 = Seconds

  skipIntroSeconds = 0;

  // =====================================
  // AUTO NEXT SETTINGS
  // =====================================

  // Auto Next is based on TOTAL SONG TIME.
  //
  // 0   = Full Song
  // 30  = 30 seconds
  // 60  = 1 minute
  // 120 = 2 minutes
  // 180 = 3 minutes
  // 300 = 5 minutes

  autoNextDuration = 0;

  // =====================================
  // PLAYBACK CONTROL VARIABLES
  // =====================================

  // Prevent duplicate next-song operations.

  private isAdvancing = false;

  // Prevent Auto Next from triggering
  // more than once for the same song.

  private autoNextTriggered = false;

  // Prevent outdated song loading operations.

  private loadRequestId = 0;

  // Prevent operations after destruction.

  private destroyed = false;

  // =====================================
  // SONG INFO PARSING (TITLE / ARTIST / MOVIE)
  // =====================================

  // Words that are labels, not artist or movie names.
  private static readonly LABEL_PART =
    /^(?:hit\s+songs?|super\s*hit.*|full\s+songs?|dance\s+songs?|video\s+songs?|official.*|lyrical.*|lyric.*|audio.*|songs?|marathi|hindi|.*\b(?:music|records|series|films|entertainment|label|official)\b.*)$/i;

  // Video / song labels that follow the real title.
  private static readonly TITLE_LABEL =
    /\s+(?:(?:19|20)\d{2}\s+)?(?:(?:4k|8k|hd|full\s*hd)\s+)?(?:video[-\s]?audio|video\s+song|full\s+lyric(?:al)?\s+video|lyric(?:al)?\s+video|official\s+(?:music\s+)?(?:video|audio)|full\s+(?:hd\s+)?video|full\s+song|music\s+video|hd\s+video|with\s+english\s+subtitles|restored\s+and\s+remastered)\b(.*)$/i;

  private static decode(value: string): string {
    try {
      return decodeURIComponent(value.replace(/\+/g, ' '));
    } catch {
      return value;
    }
  }

  private static decodeEntities(value: string): string {
    return value
      .replace(/&#x([0-9a-f]+);/gi, (_m, hex) =>
        String.fromCodePoint(parseInt(hex, 16))
      )
      .replace(/&#(\d+);/g, (_m, dec) =>
        String.fromCodePoint(parseInt(dec, 10))
      )
      .replace(/&amp;/gi, '&');
  }

  // Removes "(320 Kbps)", "[320kbps]", "(256 Kbps)" etc. from anywhere in the text.
  private static stripBitrate(value: string): string {
    return (value || '')
      .replace(/[\(\[]\s*\d+\s*k(?:bps|b)?\s*[\)\]]\s*/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private static isUnknownArtist(value: string): boolean {
    return /^(?:|unknown(?:\s+artist)?|various(?:\s+artists?)?|n\/?a)$/i
      .test(value.trim());
  }

  // True when the stored "artist" is really a raw title / file name.
  private static looksLikeRawTitle(value: string): boolean {
    return (
      value.includes('|') ||
      /\.mp3$/i.test(value) ||
      /\b(?:video|full\s+song|full\s+hd|4k|8k|hd|subtitles|remastered|lyrical)\b/i
        .test(value)
    );
  }

  private static parseSongInfo(
    rawTitle: string,
    rawArtist: string,
    url: string
  ): { title: string; artist: string; movie: string } {

    const decode = MusicPlayerComponent.decode;
    const strip = MusicPlayerComponent.stripBitrate;

    const storedTitle = strip(
      MusicPlayerComponent
        .decodeEntities(decode((rawTitle || '').trim()))
    );

    const filename = strip(
      decode(
        (url || '').split('/').pop() || ''
      ).replace(/\.mp3$/i, '')
    );

    // Choose the best source text.
    let source = storedTitle;

    if (
      !source ||
      /\.mp3$/i.test(source) ||
      (!source.includes('|') && filename.includes('|'))
    ) {
      source = filename;
    }

    // Remove bitrate anywhere: "(256 Kbps)", "(320 Kbps)", "[320kbps]".
    source = strip(source);

    // Split into parts: "Title | Movie | Singer | Label".
    const parts = source
      .split(/\s*[|｜]\s*|_{3,}|\s+_+\s+/)
      .map(part => part.trim())
      .filter(part => part.length > 0);

    let first = parts[0] || source;

    // ---------- TITLE ----------

    // Remove brackets containing non-English text: (विंचू चावला)
    first = first.replace(
      /\s*[\(\[][^)\]]*[^\x00-\x7F][^)\]]*[\)\]]/g,
      ''
    );

    // Remove prefixes like "Lyrical_ ", "Lyrics - ".
    first = first.replace(
      /^(?:lyrical|lyrics?|full|video|audio)\s*[_:\-]+\s*/i,
      ''
    );

    // Remove bracketed labels like "(Official)", "[Lyrics]".
    first = first.replace(
      /\s*[\(\[]\s*(?:\d+\s*k(?:bps)?|official[^)\]]*|audio|video|lyrics?|lyrical[^)\]]*|full song)\s*[\)\]]/gi,
      ''
    );

    // Cut everything from the video label onwards and keep the tail
    // (it may contain the artists or the movie name).
    let tail = '';

    const labelMatch = first.match(MusicPlayerComponent.TITLE_LABEL);

    if (labelMatch) {
      tail = labelMatch[1] || '';
      first = first.replace(MusicPlayerComponent.TITLE_LABEL, '');
    }

    const title = first
      .replace(/_/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[-–—,:\s]+|[-–—,:\s]+$/g, '')
      .trim() || storedTitle || 'Unknown Title';

    // ---------- ARTIST & MOVIE ----------

    const cleanPart = (value: string): string =>
      value
        .replace(/\s*[\(\[][^)\]]*[\)\]]\s*/g, ' ')
        .replace(/_/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[-–—,:\s]+|[-–—,:\s]+$/g, '')
        .trim();

    const rest = parts
      .slice(1)
      .map(cleanPart)
      .filter(part =>
        part.length > 0 &&
        !MusicPlayerComponent.LABEL_PART.test(part)
      );

    let movie = '';
    let artistParts: string[] = [];

    if (rest.length >= 2) {

      // "Title | Movie | Singer | Singer ..."
      movie = rest[0];
      artistParts = rest.slice(1);

    } else if (rest.length === 1) {

      // "Title | Singer | Label"
      artistParts = rest;

    }

    // Fallback 1: comma list after the label,
    // "... Full HD Video, Shahid K, Ayesha T, Tulip Joshi"
    if (!artistParts.length && /^\s*,/.test(tail)) {

      artistParts = tail
        .split(',')
        .map(cleanPart)
        .filter(part => part.length > 0);

    }

    // Fallback 2: underscore tail,
    // "... 4k Video-Audio _Restored and Remastered_Taarzan The Wonder Car songs"
    if (!movie && tail && !/^\s*,/.test(tail)) {

      const tailMovie = tail
        .split(/_+/)
        .map(cleanPart)
        .filter(part =>
          part.length > 0 &&
          !/restored|remaster/i.test(part)
        )
        .map(part => part.replace(/\s+songs?$/i, '').trim())
        .find(part => part.length > 0);

      movie = tailMovie || '';

    }

    // Remove duplicates, keep at most 3 names.
    const uniqueArtists = artistParts.filter(
      (name, index) =>
        artistParts.findIndex(
          other => other.toLowerCase() === name.toLowerCase()
        ) === index
    ).slice(0, 3);

    // Prefer an artist already stored in the library, if it is real
    // (not empty, and not a raw file name with labels in it).
    const storedArtist = strip(
      MusicPlayerComponent.decodeEntities(rawArtist || '')
    );

    const storedIsUsable =
      !MusicPlayerComponent.isUnknownArtist(storedArtist) &&
      !MusicPlayerComponent.looksLikeRawTitle(storedArtist);

    let artist: string;

    if (storedIsUsable) {
      artist = storedArtist;
    } else if (uniqueArtists.length) {
      artist = uniqueArtists.join(', ');
    } else {
      // No real artist found: just show the song name.
      artist = title;
    }

    return { title, artist, movie };

  }

  // =====================================
  // CURRENT SONG INDEX
  // =====================================

  // =====================================
  // AUDIO QUALITY ENHANCEMENT
  // =====================================

  /**
   * Creates the processing chain once for this audio element.
   * Chain: source -> bass -> clarity -> treble -> compressor
   * -> master gain -> speakers.
   */
  private setupAudioEnhancement(
    audio: HTMLAudioElement
  ): Promise<void> {

    try {

      if (!this.audioEnhancementInitialized) {

        const AudioContextClass =
          window.AudioContext ||
          (window as typeof window & {
            webkitAudioContext?: typeof AudioContext;
          }).webkitAudioContext;

        if (!AudioContextClass) {
          return Promise.resolve();
        }

        this.audioContext = new AudioContextClass();

        // Create this node only once for the audio element.
        this.audioSource =
          this.audioContext.createMediaElementSource(audio);

        this.bassFilter =
          this.audioContext.createBiquadFilter();
        this.bassFilter.type = 'lowshelf';
        this.bassFilter.frequency.value = 100;
        this.bassFilter.gain.value = 2;

        this.clarityFilter =
          this.audioContext.createBiquadFilter();
        this.clarityFilter.type = 'peaking';
        this.clarityFilter.frequency.value = 3000;
        this.clarityFilter.Q.value = 0.8;
        this.clarityFilter.gain.value = 1.5;

        this.trebleFilter =
          this.audioContext.createBiquadFilter();
        this.trebleFilter.type = 'highshelf';
        this.trebleFilter.frequency.value = 9000;
        this.trebleFilter.gain.value = 1;

        this.compressor =
          this.audioContext.createDynamicsCompressor();
        this.compressor.threshold.value = -18;
        this.compressor.knee.value = 18;
        this.compressor.ratio.value = 2.5;
        this.compressor.attack.value = 0.003;
        this.compressor.release.value = 0.25;

        this.masterGain =
          this.audioContext.createGain();
        this.masterGain.gain.value = 1.08;

        this.audioSource
          .connect(this.bassFilter)
          .connect(this.clarityFilter)
          .connect(this.trebleFilter)
          .connect(this.compressor)
          .connect(this.masterGain)
          .connect(this.audioContext.destination);

        this.audioEnhancementInitialized = true;
      }

      // Resume immediately from the playback request/user gesture.
      if (this.audioContext?.state === 'suspended') {
        return this.audioContext.resume().then(() => undefined);
      }

      return Promise.resolve();

    } catch (error) {

      console.warn(
        'Audio enhancement is unavailable; using normal playback.',
        error
      );

      return Promise.resolve();
    }
  }

  private resumeAudioContext(): Promise<void> {

    if (
      this.audioContext &&
      this.audioContext.state === 'suspended'
    ) {
      return this.audioContext.resume().then(() => undefined);
    }

    return Promise.resolve();
  }

  get currentIndex(): number {

    return this.songs.findIndex(
      song => song.id === this.currentSong?.id
    );

  }

  // =====================================
  // SEARCH SONGS
  // =====================================

  filterSongs(): void {

    const search = this.searchText
      .toLowerCase()
      .trim();

    // Searches title, artist and movie name.
    this.filteredSongs = this.songs.filter(song =>
      song.searchText.includes(search)
    );

  }

  // =====================================
  // WAIT FOR AUDIO METADATA
  // =====================================

  private waitForMetadata(
    audio: HTMLAudioElement
  ): Promise<void> {

    if (
      audio.readyState >= HTMLMediaElement.HAVE_METADATA
    ) {

      return Promise.resolve();

    }

    return new Promise((resolve, reject) => {

      const cleanup = () => {

        audio.removeEventListener(
          'loadedmetadata',
          onLoaded
        );

        audio.removeEventListener(
          'error',
          onError
        );

      };

      const onLoaded = () => {

        cleanup();

        resolve();

      };

      const onError = () => {

        cleanup();

        reject(
          new Error('Unable to load MP3 file.')
        );

      };

      audio.addEventListener(
        'loadedmetadata',
        onLoaded,
        { once: true }
      );

      audio.addEventListener(
        'error',
        onError,
        { once: true }
      );

    });

  }

  // =====================================
  // PLAY SELECTED SONG
  // =====================================

  async playSong(song: PlayerSong): Promise<void> {

    if (this.destroyed) return;

    if (!song || !song.url) {

      this.errorMessage = 'Invalid MP3 file path.';

      return;

    }

    const audio = this.audioPlayer.nativeElement;

    // Prepare audio enhancement immediately on the playback request.
    const enhancementPromise = this.setupAudioEnhancement(audio);

    const requestId = ++this.loadRequestId;

    // Stop previous song.

    audio.pause();

    this.currentSong = song;

    this.currentTime = 0;

    this.duration = 0;

    this.autoNextTriggered = false;

    this.isPlaying = false;

    this.errorMessage = '';

    this.autoplayBlocked = false;

    // Set new audio source.

    audio.src = song.url;

    audio.volume = this.volume;

    const metadataPromise = this.waitForMetadata(audio);

    audio.load();

    try {

      // Wait for MP3 metadata.

      await metadataPromise;

      // Ignore outdated requests.

      if (
        this.destroyed ||
        requestId !== this.loadRequestId
      ) {

        return;

      }

      this.duration = Number.isFinite(audio.duration)
        ? audio.duration
        : 0;

      // =====================================
      // INTRO SKIP
      // =====================================

      const skipTime = Math.min(

        this.skipIntroSeconds,

        Math.max(0, audio.duration - 0.5)

      );

      // Start song after Intro Skip.

      audio.currentTime = skipTime;

      this.currentTime = skipTime;

      // IMPORTANT:
      // Auto Next uses total song position.
      // Do not add Intro Skip duration.

      this.autoNextTriggered = false;

      // =====================================
      // START PLAYBACK
      // =====================================

      await enhancementPromise;

      if (this.destroyed || requestId !== this.loadRequestId) {
        return;
      }

      await audio.play();

      if (
        this.destroyed ||
        requestId !== this.loadRequestId
      ) {

        audio.pause();

        return;

      }

      this.isPlaying = true;

      // Check immediately in case the selected
      // Intro Skip is already beyond Auto Next.

      this.checkAutoNext();

    } catch (error) {

      if (requestId !== this.loadRequestId) {

        return;

      }

      console.error('Playback failed:', error);

      this.isPlaying = false;

      this.autoplayBlocked = true;

      this.errorMessage =
        'Unable to play audio. Check your MP3 file path.';

    }

  }

  // =====================================
  // HERO PLAY BUTTON
  // =====================================

  async playMusic(): Promise<void> {

    if (!this.songs.length) return;

    if (this.isPlaying) {

      await this.togglePlay();

      return;

    }

    if (!this.currentSong) {

      await this.playSong(this.songs[0]);

      return;

    }

    await this.togglePlay();

  }

  // =====================================
  // PLAY / PAUSE
  // =====================================

  async togglePlay(): Promise<void> {

    const audio = this.audioPlayer.nativeElement;

    if (!this.currentSong) {

      if (this.songs.length) {

        await this.playSong(this.songs[0]);

      }

      return;

    }

    if (audio.paused) {

      try {

        await this.resumeAudioContext();

        await audio.play();

        this.isPlaying = true;

        this.autoplayBlocked = false;

        this.errorMessage = '';

        this.checkAutoNext();

      } catch (error) {

        console.error('Playback failed:', error);

        this.isPlaying = false;

        this.autoplayBlocked = true;

        this.errorMessage =
          'Unable to play audio. Check the MP3 file.';

      }

    } else {

      audio.pause();

    }

  }

  // =====================================
  // SHUFFLE
  // =====================================

  async toggleShuffle(): Promise<void> {

    this.isShuffle = !this.isShuffle;

    if (
      this.isShuffle &&
      this.songs.length > 1 &&
      this.currentSong
    ) {

      await this.nextSong();

    }

  }

  // =====================================
  // NEXT SONG
  // =====================================

  async nextSong(): Promise<void> {

    if (
      !this.songs.length ||
      this.isAdvancing ||
      this.destroyed
    ) {

      return;

    }

    this.isAdvancing = true;

    try {

      let nextIndex: number;

      // =====================================
      // SHUFFLE MODE
      // =====================================

      if (
        this.isShuffle &&
        this.songs.length > 1
      ) {

        const availableSongs = this.songs.filter(
          song => song.id !== this.currentSong?.id
        );

        const randomSong = availableSongs[
          Math.floor(
            Math.random() * availableSongs.length
          )
        ];

        nextIndex = this.songs.indexOf(randomSong);

      } else {

        // =====================================
        // NORMAL NEXT SONG
        // =====================================

        nextIndex = this.currentIndex + 1;

        // Reached last song.

        if (nextIndex >= this.songs.length) {

          // Repeat all songs.

          if (this.repeatMode === 'all') {

            nextIndex = 0;

          } else {

            // Stop after last song.

            const audio = this.audioPlayer.nativeElement;

            audio.pause();

            this.isPlaying = false;

            this.currentTime = 0;

            return;

          }

        }

      }

      // Play next song.

      if (
        nextIndex >= 0 &&
        this.songs[nextIndex]
      ) {

        await this.playSong(
          this.songs[nextIndex]
        );

      }

    } finally {

      this.isAdvancing = false;

    }

  }

  // =====================================
  // PREVIOUS SONG
  // =====================================

  async previousSong(): Promise<void> {

    if (!this.songs.length) return;

    const audio = this.audioPlayer.nativeElement;

    // Restart current song if already played
    // for more than 3 seconds.

    if (audio.currentTime > 3) {

      const target = Math.min(

        this.skipIntroSeconds,

        Math.max(0, audio.duration - 0.5)

      );

      audio.currentTime = target;

      this.currentTime = target;

      this.autoNextTriggered = false;

      this.checkAutoNext();

      return;

    }

    let previousIndex = this.currentIndex - 1;

    if (previousIndex < 0) {

      previousIndex = this.repeatMode === 'all'
        ? this.songs.length - 1
        : 0;

    }

    await this.playSong(
      this.songs[previousIndex]
    );

  }

  // =====================================
  // SKIP INTRO
  // =====================================

  applyIntroSkip(): void {

    if (this.destroyed) return;

    const audio = this.audioPlayer.nativeElement;

    if (
      !this.currentSong ||
      audio.readyState < HTMLMediaElement.HAVE_METADATA
    ) {

      return;

    }

    // Skip only when still inside selected intro.

    if (
      audio.currentTime < this.skipIntroSeconds
    ) {

      const target = Math.min(

        this.skipIntroSeconds,

        Math.max(0, audio.duration - 0.5)

      );

      audio.currentTime = target;

      this.currentTime = target;

      // Do not add intro time to Auto Next.
      // Auto Next always checks audio.currentTime.

      this.autoNextTriggered = false;

    }

    // Check Auto Next after changing Intro Skip.

    this.checkAutoNext();

  }

  // =====================================
  // APPLY AUTO NEXT SETTINGS
  // =====================================

  applyAutoNext(): void {

    if (this.destroyed) return;

    // Reset trigger so the newly selected
    // duration is checked immediately.

    this.autoNextTriggered = false;

    this.checkAutoNext();

  }

  // =====================================
  // AUTO NEXT CHECK
  // =====================================

  private checkAutoNext(): void {

    if (

      this.destroyed ||

      !this.currentSong ||

      !this.isPlaying ||

      this.autoNextDuration <= 0 ||

      this.isAdvancing ||

      this.autoNextTriggered

    ) {

      return;

    }

    const audio = this.audioPlayer.nativeElement;

    if (

      audio.paused ||

      audio.seeking ||

      audio.readyState < HTMLMediaElement.HAVE_METADATA

    ) {

      return;

    }

    // Compare directly with total song time.
    //
    // Example:
    // Intro Skip = 20 seconds
    // Auto Next  = 30 seconds
    //
    // At 00:20 -> continue playing
    // At 00:30 -> play next song
    //
    // Do NOT calculate: 20 + 30 = 50 seconds.

    if (
      audio.currentTime >= this.autoNextDuration
    ) {

      // Prevent duplicate execution.

      this.autoNextTriggered = true;

      // Automatically play next song.

      void this.nextSong();

    }

  }

  // =====================================
  // AUDIO TIME UPDATE
  // =====================================

  onAudioTimeUpdate(): void {

    const audio = this.audioPlayer.nativeElement;

    this.currentTime = audio.currentTime;

    // Check Auto Next on every time update.

    this.checkAutoNext();

  }

  // =====================================
  // SONG ENDED
  // =====================================

  async onSongEnded(): Promise<void> {

    if (this.destroyed) return;

    // Repeat current song.

    if (
      this.repeatMode === 'one' &&
      this.currentSong
    ) {

      await this.playSong(
        this.currentSong
      );

      return;

    }

    // Automatically play next song.

    await this.nextSong();

  }

  // =====================================
  // REPEAT
  // =====================================

  toggleRepeat(): void {

    if (this.repeatMode === 'off') {

      this.repeatMode = 'all';

    } else if (this.repeatMode === 'all') {

      this.repeatMode = 'one';

    } else {

      this.repeatMode = 'off';

    }

  }

  // =====================================
  // AUDIO PLAY EVENT
  // =====================================

  onAudioPlay(): void {

    this.isPlaying = true;

    this.autoplayBlocked = false;

  }

  // =====================================
  // AUDIO PAUSE EVENT
  // =====================================

  onAudioPause(): void {

    this.isPlaying = false;

  }

  // =====================================
  // UPDATE DURATION
  // =====================================

  updateDuration(): void {

    const audio = this.audioPlayer.nativeElement;

    this.duration = Number.isFinite(audio.duration)
      ? audio.duration
      : 0;

  }

  // =====================================
  // SEEK
  // =====================================

  seek(event: Event): void {

    const input = event.target as HTMLInputElement;

    const audio = this.audioPlayer.nativeElement;

    if (!this.duration) return;

    audio.currentTime = Number(input.value);

    this.currentTime = audio.currentTime;

    // Seeking beyond Auto Next position
    // will trigger Auto Next on the next check.

    this.checkAutoNext();

  }

  // =====================================
  // VOLUME
  // =====================================

  changeVolume(event: Event): void {

    const input = event.target as HTMLInputElement;

    this.volume = Number(input.value);

    this.audioPlayer.nativeElement.volume =
      this.volume;

  }

  // =====================================
  // AUDIO ERROR
  // =====================================

  onAudioError(): void {

    const audio = this.audioPlayer.nativeElement;

    if (!audio.error) return;

    console.error('Audio error:', {

      source: audio.currentSrc,

      code: audio.error.code,

      message: audio.error.message

    });

    this.isPlaying = false;

    this.errorMessage =
      'Audio could not load. Check your MP3 file path.';

  }

  // =====================================
  // FORMAT TIME
  // =====================================

  formatTime(seconds: number): string {

    if (!Number.isFinite(seconds)) {

      return '0:00';

    }

    const minutes = Math.floor(seconds / 60);

    const remainingSeconds =
      Math.floor(seconds % 60);

    return `${minutes}:${remainingSeconds
      .toString()
      .padStart(2, '0')}`;

  }

  // =====================================
  // TRACK BY ID
  // =====================================

  trackById(index: number, song: PlayerSong): number {

    return song.id;

  }

  // =====================================
  // CLEANUP
  // =====================================

  
  // =====================================
  // CLEANUP
  // =====================================

  ngOnDestroy(): void {

    this.destroyed = true;

    this.loadRequestId++;

    if (this.audioPlayer?.nativeElement) {

      const audio = this.audioPlayer.nativeElement;

      audio.pause();

      audio.removeAttribute('src');

      audio.load();

    }

    // Close Web Audio context safely.
    if (
      this.audioContext &&
      this.audioContext.state !== 'closed'
    ) {
      void this.audioContext.close();
    }

  }
  
}
