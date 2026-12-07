import { GoogleGenAI } from '@google/genai'
import { useShelfStore } from '@/stores/shelf'
import { useOptionsStore } from '@/stores/options'

export default class Agent {
  // Super Agent
  // This is the Agent top-level class to be inherited from
  // This class provides all AI handling, evaluation, data cleaning and checking

  // Agent Prompt
  systemPrompt = 'You are a super-helpful AI assistent.'
  responseFormat = null
  responseExample = null
  responseExamples = null

  // Options
  shelf = useShelfStore()
  options = useOptionsStore()
  timeout = 30000
  aiKey = ''

  // Google AI
  generationConfig = {
    temperature: 0.7,
  }
  googleAi = null

  // AI lazy init
  getGoogleAi() {
    if (!this.options.aiApiKey) {
      throw new Error('Missing API key')
    }
    if (!this.googleAi || this.aiKey !== this.options.aiApiKey) {
      this.googleAi = new GoogleGenAI({
        apiKey: this.options.aiApiKey,
      })
      this.aiKey = this.options.aiApiKey
    }
    return this.googleAi
  }

  // Extend prompt with format and example if available
  enhance_prompt(prompt) {
    if (this.responseFormat) {
      prompt = `${prompt}

You must exclusively use this exact json template for your answer and nothing else:

${this.responseFormat}`
    }
    if (this.responseExamples) {
      // Multi-Shot
      prompt = `${prompt}

### OUTPUT EXAMPLES ###

${this.responseExamples}`
    } else if (this.responseExample) {
      // One-Shot
      prompt = `${prompt}

### OUTPUT EXAMPLE ###

${this.responseExample}`
    }
    return prompt
  }

  // Run on Google API
  async query_google(prompt) {
    // For Google models directly attach system and user prompt
    prompt = `${this.systemPrompt}\n\n${prompt}`

    // Generate response
    const response = await this.getGoogleAi().models.generateContent({
      model: this.options.aiModel,
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
      timeout: this.timeout,
      generationConfig: this.generationConfig,
      safetySettings: this.options.aiSafetySettingsGemini,
    })
    console.log('== RESPONSE ==\n' + response.text)
    console.log(response)

    return { text: response.text, tokens: response.usageMetadata.totalTokenCount }
  }

  // Run on Open AI API
  async query_openai(prompt, type = 'json') {
    const body = {
      model: this.options.aiModel,
      reasoning: { effort: 'low' },
      instructions: this.systemPrompt + this.options.aiSafetyPromptOpenAi,
      input: prompt,
    }

    if (type === 'json') {
      body.text = {
        format: {
          type: 'json_object',
        },
      }
    }

    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.options.aiApiKey}`,
      },
      body: JSON.stringify(body),
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`OpenAI API error: ${errorText}`)
    }

    const data = await response.json()
    console.log(data)

    const outputItems = data.output ?? []

    const textItem = outputItems
      .flatMap((item) => item.content ?? [])
      .find((item) => item.type === 'output_text')

    if (!textItem) {
      throw new Error('No text output returned from model')
    }
    const textContent = textItem.text

    console.log('== RESPONSE ==\n' + textContent)

    return {
      text: textContent,
      tokens: data.usage?.total_tokens || 0,
    }
  }

  // Run on DeepSeek API
  async query_deepseek(prompt, type = 'json') {
    const body = {
      model: this.options.aiModel,
      messages: [
        {
          role: 'system',
          content: this.systemPrompt + this.options.aiSafetyPromptOpenAi,
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
    }

    if (type === 'json') {
      body.response_format = {
        type: 'json_object',
      }
    }

    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.options.aiApiKey}`,
      },
      body: JSON.stringify(body),
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`DeepSeek API error: ${errorText}`)
    }

    const data = await response.json()
    console.log(data)

    const textContent = data.choices?.[0]?.message?.content
    if (!textContent) {
      throw new Error('No text output returned from model')
    }

    console.log('== RESPONSE ==\n' + textContent)

    return {
      text: textContent,
      tokens: data.usage?.total_tokens || 0,
    }
  }

  // Check if API and model settings work
  async checkApi() {
    const prompt = 'Just answer: Okay'
    let response = null
    try {
      if (this.options.aiVendor === 'Google') {
        response = await this.query_google(prompt, 'text')
      } else if (this.options.aiVendor === 'OpenAI') {
        response = await this.query_openai(prompt, 'text')
      } else if (this.options.aiVendor === 'DeepSeek') {
        response = await this.query_deepseek(prompt, 'text')
      } else {
        throw new Error('AI Vendor not supported')
      }
    } catch {
      return false
    }
    this.shelf.log({ agent: 'ApiCheck', character: 'SYSTEM', tokens: response.tokens })
    if (!response.text) {
      return false
    }
    return true
  }

  async query({ prompt, type = 'json' }) {
    prompt = this.enhance_prompt(prompt)
    console.log(`== PROMPT ==\n${prompt}`)

    // Legal Check: did user give permission?
    if (!this.options.legalAllowAI) {
      throw new Error(
        'Data submission not allowed. You need us to give permission to send your data first! Go to the Options view and see under "AI Configuration"',
      )
    }

    // Run AI Model
    let response = null
    if (this.options.aiVendor === 'Google') {
      response = await this.query_google(prompt)
    } else if (this.options.aiVendor === 'OpenAI') {
      response = await this.query_openai(prompt, type)
    } else if (this.options.aiVendor === 'DeepSeek') {
      response = await this.query_deepseek(prompt, type)
    } else {
      throw new Error('AI Vendor not supported')
    }

    // Return text or JSON
    let responseText = response.text
    if (type === 'json') {
      let parsed
      try {
        parsed = JSON.parse(responseText)
      } catch {
        const start = responseText.indexOf('{')
        const end = responseText.lastIndexOf('}')
        if (start === -1 || end === -1) {
          throw new Error('Invalid JSON response from model')
        }
        parsed = JSON.parse(responseText.substring(start, end + 1))
      }
      return { answer: parsed, tokens: response.tokens }
    } else {
      return { answer: responseText, tokens: response.tokens }
    }
  }

  // --- Shared helper methods ---

  // Build text block: descriptions of Others
  others_profiles({ actor }) {
    const other_chars = Object.values(actor.room.characters).filter((char) => char.id != actor.id)
    const descriptions = other_chars.map((char) => char.externalDescription).join('\n\n')
    if (other_chars.length === 0) {
      return `No other character present to interact with.`
    } else if (other_chars.length === 1) {
      return `${descriptions}\n\nThis is the only character you can interact with.`
    } else {
      return `${descriptions}\n\nThese are the only characters you can interact with.`
    }
  }
}
